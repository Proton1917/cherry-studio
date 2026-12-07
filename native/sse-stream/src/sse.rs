/// Incremental WHATWG-compliant SSE byte-stream decoder.
/// Buffers raw bytes until complete line boundaries so arbitrary UTF-8 chunk splits never corrupt codepoints.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseFrame {
    pub event: Option<String>,
    pub data: String,
}

#[derive(Default)]
pub struct SseDecoder {
    line_buf: Vec<u8>,
    event_name: Option<String>,
    data_lines: Vec<String>,
    saw_bom_check: bool,
    pending_cr: bool,
}

impl SseDecoder {
    pub fn push(&mut self, mut bytes: &[u8], out: &mut Vec<SseFrame>) {
        if !self.saw_bom_check && !bytes.is_empty() {
            // Buffer up to 3 bytes if the very first chunk could be a split UTF-8 BOM.
            if self.line_buf.is_empty() && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
                bytes = &bytes[3..];
                self.saw_bom_check = true;
            } else if self.line_buf.len() + bytes.len() >= 3 {
                self.saw_bom_check = true;
            }
        }

        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if self.pending_cr {
                self.pending_cr = false;
                if b == b'\n' {
                    i += 1;
                    continue;
                }
            }

            if b == b'\r' {
                self.flush_line(out);
                self.pending_cr = true;
                i += 1;
            } else if b == b'\n' {
                self.flush_line(out);
                i += 1;
            } else {
                self.line_buf.push(b);
                i += 1;
            }
        }
    }

    pub fn finish(&mut self, out: &mut Vec<SseFrame>) {
        self.pending_cr = false;
        if !self.line_buf.is_empty() {
            self.flush_line(out);
        }
        self.dispatch(out);
    }

    fn flush_line(&mut self, out: &mut Vec<SseFrame>) {
        if !self.saw_bom_check {
            self.saw_bom_check = true;
            if self.line_buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
                self.line_buf.drain(0..3);
            }
        } else if self.line_buf.starts_with(&[0xEF, 0xBB, 0xBF]) && self.data_lines.is_empty() && self.event_name.is_none() {
            // Handle BOM split across initial 1-byte chunks
            self.line_buf.drain(0..3);
        }

        if self.line_buf.is_empty() {
            self.dispatch(out);
            return;
        }

        let line = String::from_utf8_lossy(&self.line_buf);
        if line.starts_with(':') {
            // Comment line (e.g. `: OPENROUTER PROCESSING`)
            self.line_buf.clear();
            return;
        }

        let (field, value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line.as_ref(), ""),
        };

        match field {
            "event" => {
                self.event_name = Some(value.to_string());
            }
            "data" => {
                self.data_lines.push(value.to_string());
            }
            _ => {}
        }

        self.line_buf.clear();
    }

    fn dispatch(&mut self, out: &mut Vec<SseFrame>) {
        if self.data_lines.is_empty() {
            self.event_name = None;
            return;
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        let event = self.event_name.take();
        out.push(SseFrame { event, data });
    }
}
