//! The small email payload shared with the DSH quick memo plugin.
//!
//! One message is one immutable note revision. The body is base64-encoded JSON
//! so the same message survives any IMAP server's transfer encoding unchanged.

use crate::store::Note;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNote {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub rev_by: String,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub images: Vec<Value>,
}

pub fn build_note_message(note: &Note, email: &str) -> Result<String, String> {
    let payload = json!({
        "v": 1,
        "kind": "note",
        "id": note.id,
        "text": note.text,
        "createdAt": note.created_at,
        "updatedAt": note.updated_at,
        "revBy": note.rev_by,
        "deleted": note.deleted,
        "images": note.images,
    });
    let body = BASE64.encode(
        serde_json::to_vec(&payload).map_err(|error| format!("序列化笔记失败：{error}"))?,
    );
    let message_id = Uuid::new_v4();
    Ok(format!(
        "From: \"Quick Memo\" <quick-memo@localhost>\r\n\
To: <{email}>\r\n\
Subject: [Quick Memo] note {note_id}\r\n\
Date: {date}\r\n\
Message-ID: <{message_id}@quick-memo.local>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
Content-Transfer-Encoding: base64\r\n\
Auto-Submitted: auto-generated\r\n\
X-DSH-Memo: 1\r\n\
X-DSH-Kind: note\r\n\
X-DSH-Note-Id: {note_id}\r\n\
X-DSH-Note-Updated: {updated_at}\r\n\
X-DSH-Note-Device: {device}\r\n\
X-DSH-Note-Deleted: {deleted}\r\n\
\r\n\
{body}\r\n",
        email = sanitize_header(email),
        note_id = note.id,
        date = Utc::now().to_rfc2822(),
        updated_at = note.updated_at,
        device = sanitize_header(&note.rev_by),
        deleted = if note.deleted { 1 } else { 0 },
    ))
}

pub fn parse_note_message(raw: &[u8]) -> Result<RemoteNote, String> {
    let text = String::from_utf8_lossy(raw);
    let split = text
        .find("\r\n\r\n")
        .map(|index| (index, 4))
        .or_else(|| text.find("\n\n").map(|index| (index, 2)))
        .ok_or_else(|| "邮件缺少头/正文分隔".to_string())?;
    let headers_lower = text[..split.0].to_ascii_lowercase();
    if !headers_lower.contains("x-dsh-memo:") && !headers_lower.contains("x-dsh-kind:") {
        return Err("不是 Quick Memo 同步邮件".to_string());
    }
    let body = text[split.0 + split.1..]
        .trim()
        .replace(['\r', '\n', ' ', '\t'], "");
    let bytes = BASE64
        .decode(body)
        .map_err(|error| format!("邮件正文不是有效的 base64：{error}"))?;
    let note: RemoteNote =
        serde_json::from_slice(&bytes).map_err(|error| format!("邮件 JSON 解析失败：{error}"))?;
    if note.v != 1 || note.kind != "note" || !is_valid_note_id(&note.id) || note.updated_at <= 0 || note.rev_by.trim().is_empty() {
        return Err("邮件不是有效的笔记修订".to_string());
    }
    Ok(note)
}

fn is_valid_note_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (1..=80).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes.iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

fn sanitize_header(value: &str) -> String {
    value
        .chars()
        .filter(|character| !matches!(character, '\r' | '\n' | '<' | '>'))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_note_message() {
        let note = Note {
            id: "note-1".into(),
            text: "hello #desktop".into(),
            created_at: 100,
            updated_at: 200,
            rev_by: "device-a".into(),
            deleted: false,
            synced_rev: None,
            images: vec![json!({"id": "img-1", "mime": "image/png", "data": "AA=="})],
        };
        let raw = build_note_message(&note, "me@example.com").unwrap();
        let parsed = parse_note_message(raw.as_bytes()).unwrap();
        assert_eq!(parsed.id, "note-1");
        assert_eq!(parsed.text, "hello #desktop");
        assert_eq!(parsed.updated_at, 200);
        assert_eq!(parsed.rev_by, "device-a");
        assert!(!parsed.deleted);
        assert_eq!(parsed.images.len(), 1);
        assert_eq!(parsed.images[0]["id"], "img-1");
    }

    #[test]
    fn round_trips_a_tombstone() {
        let note = Note {
            id: "note-2".into(),
            text: String::new(),
            created_at: 1,
            updated_at: 2,
            rev_by: "device-b".into(),
            deleted: true,
            synced_rev: None,
            images: Vec::new(),
        };
        let raw = build_note_message(&note, "me@example.com").unwrap();
        assert!(parse_note_message(raw.as_bytes()).unwrap().deleted);
    }

    #[test]
    fn accepts_plugin_style_message_and_rejects_foreign_or_verify_mail() {
        let note = Note {
            id: "9f8e7d6c-1234-4000-8000-abcdefabcdef".into(),
            text: "from plugin #标签".into(),
            created_at: 100,
            updated_at: 200,
            rev_by: "device-x".into(),
            deleted: false,
            synced_rev: None,
            images: Vec::new(),
        };
        let raw = build_note_message(&note, "me@example.com").unwrap();
        assert!(parse_note_message(raw.as_bytes()).is_ok());

        let verify_payload = base64::engine::general_purpose::STANDARD.encode(
            serde_json::to_vec(&json!({"v":1,"kind":"verify","code":"abc","email":"a@b.c","deviceId":"dev1","at":1})).unwrap(),
        );
        let verify_msg = format!("From: a@b.c\r\nX-DSH-Memo: 1\r\nX-DSH-Kind: verify\r\n\r\n{verify_payload}\r\n");
        assert!(parse_note_message(verify_msg.as_bytes()).is_err(), "verify mail must not merge as a note");

        let foreign = format!("From: someone@example.com\r\nSubject: hi\r\n\r\n{}\r\n", BASE64.encode(b"hello"));
        assert!(parse_note_message(foreign.as_bytes()).is_err(), "foreign mail without marker must be ignored");
    }

    fn fixture(name: &str) -> Vec<u8> {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test/fixtures/");
        std::fs::read(format!("{path}{name}")).expect("shared fixture exists")
    }

    #[test]
    fn parses_the_same_shared_eml_fixtures_as_plugin() {
        let plain = parse_note_message(&fixture("note-plain.eml")).unwrap();
        assert_eq!(plain.id, "fixture-note-1");
        assert_eq!(plain.text, "第一条跨端共享测试 #共享\n第二行");
        assert_eq!(plain.updated_at, 1766000001000);
        assert_eq!(plain.rev_by, "device-alpha");

        let image = parse_note_message(&fixture("note-with-image.eml")).unwrap();
        assert_eq!(image.id, "fixture-note-2");
        assert_eq!(image.images.len(), 1);
        assert_eq!(image.images[0]["id"], "imgfixture01");
        assert_eq!(image.images[0]["mime"], "image/png");

        let tomb = parse_note_message(&fixture("note-tombstone.eml")).unwrap();
        assert!(tomb.deleted);
        assert_eq!(tomb.id, "fixture-note-3");

        assert!(parse_note_message(&fixture("verify.eml")).is_err(), "verify mail is not a note");
        assert!(parse_note_message(&fixture("foreign.eml")).is_err(), "foreign mail is ignored");
    }
}
