//! Minimal IMAP sync for the desktop app.
//!
//! The mailbox folder is an append-only log of note revisions, exactly like the
//! DSH plugin. Revisions are fetched incrementally by UID and merged by
//! `(updatedAt, revBy)`; image payloads are kept on notes for round-tripping.

use crate::mime::{build_note_message, parse_note_message, RemoteNote};
use crate::store::{revision, Account, Store};
use chrono::Utc;
use imap::extensions::idle::SetReadTimeout;
use imap::ClientBuilder;
use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const KEYRING_SERVICE: &str = "dsh-quicknotes";
const DEFAULT_FOLDER: &str = "DSH Notes";
const MAX_PUSH_PER_SYNC: usize = 40;
const MAX_FETCH_PER_SYNC: usize = 300;
const FETCH_BATCH: usize = 40;
const IMAP_READ_TIMEOUT: Duration = Duration::from_secs(30);

// Serialize IMAP runs process-wide so manual clicks and background timers never
// open two concurrent sessions on the same mailbox and duplicate pushes.
static SYNC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

type ImapSession = imap::Session<imap::Connection>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub folder: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub fetched: usize,
    pub pushed: usize,
    pub last_sync_at: i64,
}

pub fn verify_and_save(store: Arc<Mutex<Store>>, input: AccountInput) -> Result<(), String> {
    let account = normalize_account(&input)?;
    let target = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        let target = guard.snapshot().active;
        if let Some(name) = guard.email_conflict(&account.email, &target) {
            return Err(format!(
                "这个邮箱已经绑定在「{name}」笔记本上，一个邮箱只能绑定一个笔记本"
            ));
        }
        target
    };
    let previous = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.account_for(&target)
    };

    let mut session = open_session(&account.host, account.port, &account.email, &input.password)?;
    ensure_folder(&mut session, &account.folder)?;
    let _ = session.logout();

    save_password(&account.email, &input.password)?;
    let mut guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
    guard.set_account_for(&target, account.clone())?;
    drop(guard);

    if let Some(previous) = previous {
        if previous.email != account.email {
            delete_password(&previous.email);
        }
    }
    Ok(())
}

pub fn disconnect(store: Arc<Mutex<Store>>) -> Result<(), String> {
    let mut guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
    let target = guard.snapshot().active;
    if let Some(account) = guard.account_for(&target) {
        guard.clear_account_for(&target)?;
        drop(guard);
        delete_password(&account.email);
    } else {
        guard.clear_account_for(&target)?;
    }
    Ok(())
}

pub fn sync(store: Arc<Mutex<Store>>) -> Result<SyncOutcome, String> {
    let _guard = SYNC_LOCK.lock().map_err(|_| "同步锁失败".to_string())?;
    let target = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.snapshot().active
    };
    run_target_sync(&store, &target)
}

/// Background pass over every notebook that has a mailbox bound. Skips the pass
/// if a sync is already running and keeps going when one notebook fails.
pub fn sync_all_configured(store: Arc<Mutex<Store>>) -> usize {
    let Ok(_guard) = SYNC_LOCK.try_lock() else {
        return 0;
    };
    let ids = match store.lock() {
        Ok(guard) => guard.configured_notebook_ids(),
        Err(_) => return 0,
    };
    let mut ran = 0usize;
    for id in ids {
        if run_target_sync(&store, &id).is_ok() {
            ran += 1;
        }
    }
    ran
}

fn run_target_sync(store: &Arc<Mutex<Store>>, target: &str) -> Result<SyncOutcome, String> {
    let account = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard
            .account_for(target)
            .ok_or_else(|| "还没有连接邮箱".to_string())?
    };

    let password = load_password(&account.email)
        .map_err(|_| "邮箱密码未保存，请重新连接邮箱".to_string())?;

    let result = sync_inner(store.clone(), target, &account, &password);
    if let Err(error) = &result {
        if let Ok(mut guard) = store.lock() {
            let _ = guard.set_sync_error_for(target, error);
        }
    }
    result
}

fn sync_inner(
    store: Arc<Mutex<Store>>,
    target: &str,
    account: &Account,
    password: &str,
) -> Result<SyncOutcome, String> {
    let (cursor_uid, cursor_uid_validity) = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.sync_cursor_for(target)?
    };

    let mut session = open_session(&account.host, account.port, &account.email, password)?;
    let server_uid_validity = ensure_folder(&mut session, &account.folder)?;
    let server_uid_validity_str = server_uid_validity.map(|value| value.to_string());

    // Rewind to 0 when UIDVALIDITY changed; otherwise resume strictly above our cursor.
    let mut effective_last_uid = cursor_uid;
    if let (Some(local), Some(remote)) = (&cursor_uid_validity, &server_uid_validity_str) {
        if local != remote {
            effective_last_uid = 0;
        }
    }

    let query = if effective_last_uid > 0 {
        format!("UID {}", effective_last_uid.saturating_add(1))
    } else {
        "ALL".to_string()
    };
    let found_set = session
        .uid_search(query)
        .map_err(|error| format!("检索邮件目录失败：{error}"))?;
    // IMAP `n:*` can still match the highest UID below n; filter strictly above.
    let mut found: Vec<u32> = found_set
        .into_iter()
        .filter(|uid| *uid > effective_last_uid)
        .collect();
    found.sort_unstable();
    let to_fetch: Vec<u32> = found.into_iter().take(MAX_FETCH_PER_SYNC).collect();

    let mut fetched_count = 0usize;
    let mut advanced_uid = effective_last_uid;
    for batch in to_fetch.chunks(FETCH_BATCH) {
        let set = batch
            .iter()
            .map(|uid| uid.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let messages = session
            .uid_fetch(&set, "BODY.PEEK[]")
            .map_err(|error| format!("读取笔记邮件失败：{error}"))?;
        let mut batch_notes: Vec<RemoteNote> = Vec::new();
        for message in messages.iter() {
            if let Some(body) = message.body() {
                if let Ok(note) = parse_note_message(body) {
                    batch_notes.push(note);
                }
            }
        }
        if let Some(last) = batch.last() {
            advanced_uid = advanced_uid.max(*last);
        }
        fetched_count += batch_notes.len();
        {
            // Persist merged revisions and cursor together per batch so an
            // interrupted run never refetches batches it already applied.
            let mut guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
            for note in &batch_notes {
                guard.merge_remote_for(target, note)?;
            }
            guard.finish_sync_for(target, advanced_uid, server_uid_validity_str.clone(), Utc::now().timestamp_millis())?;
        }
    }

    let pending = {
        let guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.pending_notes_for(target, MAX_PUSH_PER_SYNC)?
    };

    let mut pushed = 0usize;
    for note in pending {
        let pushed_rev = revision(&note);
        let raw = build_note_message(&note, &account.email)?;
        session
            .append(&account.folder, raw.as_bytes())
            .finish()
            .map_err(|error| format!("写入笔记失败：{error}"))?;
        let mut guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.mark_synced_for(target, &note.id, &pushed_rev)?;
        guard.save()?;
        pushed += 1;
    }

    let now = Utc::now().timestamp_millis();
    {
        let mut guard = store.lock().map_err(|_| "本地存储锁失败".to_string())?;
        guard.finish_sync_for(target, advanced_uid, server_uid_validity_str, now)?;
    }
    let _ = session.logout();

    Ok(SyncOutcome {
        fetched: fetched_count,
        pushed,
        last_sync_at: now,
    })
}

fn open_session(host: &str, port: u16, email: &str, password: &str) -> Result<ImapSession, String> {
    let client = ClientBuilder::new(host, port)
        .connect()
        .map_err(|error| format!("连接失败：{error}"))?;
    // `ClientBuilder::connect()` has already read the greeting; apply a read
    // timeout on the transport and wrap it back without re-reading the greeting.
    let mut stream = client
        .into_inner()
        .map_err(|error| format!("连接失败：{error}"))?;
    stream
        .set_read_timeout(Some(IMAP_READ_TIMEOUT))
        .map_err(|error| format!("设置 IMAP 超时失败：{error}"))?;
    let mut client = imap::Client::new(stream);
    client.greeting_read = true;
    let session = client
        .login(email, password)
        .map_err(|(error, _)| format!("登录失败：{error}"))?;
    Ok(session)
}

fn ensure_folder(session: &mut ImapSession, folder: &str) -> Result<Option<u32>, String> {
    let names = session
        .list(None, Some("*"))
        .map_err(|error| format!("读取邮箱目录失败：{error}"))?;
    let exists = names.iter().any(|name| name.name() == folder);
    if !exists {
        session
            .create(folder)
            .map_err(|error| format!("创建同步文件夹失败：{error}"))?;
    }
    let mailbox = session
        .select(folder)
        .map_err(|error| format!("打开同步文件夹失败：{error}"))?;
    Ok(mailbox.uid_validity)
}

fn normalize_account(input: &AccountInput) -> Result<Account, String> {
    let email = input.email.trim().to_lowercase();
    if !email.contains('@') || email.len() < 3 {
        return Err("请输入有效的邮箱地址".to_string());
    }
    if input.password.is_empty() {
        return Err("请输入应用专用密码或授权码".to_string());
    }
    if has_control(&email) {
        return Err("邮箱地址包含非法字符".to_string());
    }
    let folder = if input.folder.trim().is_empty() {
        DEFAULT_FOLDER.to_string()
    } else {
        input.folder.trim().to_string()
    };
    if folder.len() > 80 || has_control(&folder) {
        return Err("同步文件夹名称不合法".to_string());
    }
    let host_input = input.host.trim().trim_start_matches("imap://");
    let host = if host_input.is_empty() {
        guess_host(&email)
    } else {
        host_input
            .trim_end_matches('/')
            .split(':')
            .next()
            .unwrap_or("")
            .to_lowercase()
    };
    if host.is_empty() || !host.contains('.') || has_control(&host) {
        return Err("IMAP 服务器地址不正确".to_string());
    }
    let port = if input.port == 0 { 993 } else { input.port };
    Ok(Account {
        email,
        host,
        port,
        secure: true,
        folder,
        connected_at: Utc::now().timestamp_millis(),
    })
}

fn guess_host(email: &str) -> String {
    let domain = email.split('@').nth(1).unwrap_or("");
    match domain {
        "gmail.com" | "googlemail.com" => "imap.gmail.com",
        "icloud.com" | "me.com" | "mac.com" => "imap.mail.me.com",
        "qq.com" | "foxmail.com" | "vip.qq.com" => "imap.qq.com",
        "163.com" | "126.com" | "yeah.net" => "imap.163.com",
        "outlook.com" | "hotmail.com" | "live.com" => "outlook.office365.com",
        other => return format!("imap.{other}"),
    }
    .to_string()
}

fn save_password(email: &str, password: &str) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, email)
        .map_err(|error| format!("打开系统凭据失败：{error}"))?;
    entry
        .set_password(password)
        .map_err(|error| format!("保存邮箱密码失败：{error}"))
}

fn load_password(email: &str) -> Result<String, String> {
    let entry = Entry::new(KEYRING_SERVICE, email)
        .map_err(|error| format!("打开系统凭据失败：{error}"))?;
    entry
        .get_password()
        .map_err(|error| format!("读取邮箱密码失败：{error}"))
}

pub fn delete_password(email: &str) {
    if let Ok(entry) = Entry::new(KEYRING_SERVICE, email) {
        let _ = entry.delete_credential();
    }
}

fn has_control(value: &str) -> bool {
    value.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use std::path::PathBuf;

    fn temp_store(name: &str) -> (Arc<Mutex<Store>>, PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "quick-memo-sync-{name}-{}.json",
            uuid::Uuid::new_v4()
        ));
        let store = Store::open(path.clone()).unwrap();
        (Arc::new(Mutex::new(store)), path)
    }

    #[test]
    #[ignore = "requires a disposable IMAP test mailbox in environment variables"]
    fn live_sync_between_two_local_stores() {
        let email = std::env::var("QUICK_MEMO_TEST_EMAIL").expect("QUICK_MEMO_TEST_EMAIL");
        let password = std::env::var("QUICK_MEMO_TEST_PASSWORD").expect("QUICK_MEMO_TEST_PASSWORD");
        let host = std::env::var("QUICK_MEMO_TEST_HOST").unwrap_or_else(|_| "imap.ethereal.email".into());
        let port = std::env::var("QUICK_MEMO_TEST_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(993);
        let folder = std::env::var("QUICK_MEMO_TEST_FOLDER").expect("QUICK_MEMO_TEST_FOLDER");
        let account = Account {
            email: email.clone(),
            host,
            port,
            secure: true,
            folder,
            connected_at: Utc::now().timestamp_millis(),
        };

        let (first, first_path) = temp_store("first");
        {
            let mut store = first.lock().unwrap();
            let id = store.snapshot().active;
            store.set_account_for(&id, account.clone()).unwrap();
            store.create_note("desktop live sync").unwrap();
        }
        let first_id = first.lock().unwrap().snapshot().active;
        let first_result = sync_inner(first.clone(), &first_id, &account, &password).unwrap();
        assert!(first_result.pushed >= 1);
        assert_eq!(first.lock().unwrap().snapshot().pending, 0);

        let (second, second_path) = temp_store("second");
        {
            let mut store = second.lock().unwrap();
            let id = store.snapshot().active;
            store.set_account_for(&id, account.clone()).unwrap();
        }
        let second_id = second.lock().unwrap().snapshot().active;
        let second_result = sync_inner(second.clone(), &second_id, &account, &password).unwrap();
        assert!(second_result.fetched >= 1);
        let snapshot = second.lock().unwrap().snapshot();
        assert!(snapshot.notes.iter().any(|note| note.text == "desktop live sync"));
        assert_eq!(snapshot.pending, 0);

        std::fs::remove_file(first_path).ok();
        std::fs::remove_file(second_path).ok();
    }
}
