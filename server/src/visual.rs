use std::collections::HashMap;

use crate::models::{FrameEntry, TelemetrySample, VisualOutput};

const MAX_PPM_DIM: usize = 256;

/// Parses a single `@FRAME <w> <h> <row0>|<row1>|... [k=v ...]` line.
pub fn parse_frame_line(line: &str) -> Option<FrameEntry> {
    let rest = line.trim().strip_prefix("@FRAME")?.trim();
    let mut parts = rest.split_whitespace();
    let width: usize = parts.next()?.parse().ok()?;
    let height: usize = parts.next()?.parse().ok()?;
    let grid_raw = parts.next()?;

    if width == 0 || height == 0 || width > 128 || height > 128 {
        return None;
    }

    let rows: Vec<String> = grid_raw.split('|').map(|s| s.to_string()).collect();
    if rows.is_empty() {
        return None;
    }

    let mut meta = HashMap::new();
    for tok in parts {
        if let Some((k, v)) = tok.split_once('=') {
            if !k.is_empty() {
                meta.insert(k.to_string(), v.to_string());
            }
        }
    }

    Some(FrameEntry {
        width,
        height,
        rows,
        meta,
    })
}

/// Parses a single `@TELEMETRY <tick> <alt> <vel> <fuel> <thrust> [status]` line.
pub fn parse_telemetry_line(line: &str) -> Option<TelemetrySample> {
    let rest = line.trim().strip_prefix("@TELEMETRY")?.trim();
    let mut parts = rest.split_whitespace();
    let tick: i64 = parts.next()?.parse().ok()?;
    let alt: f64 = parts.next()?.parse().ok()?;
    let vel: f64 = parts.next()?.parse().ok()?;
    let fuel: f64 = parts.next()?.parse().ok()?;
    let thrust: f64 = parts.next()?.parse().ok()?;
    let status = parts.next().map(|s| s.to_string());

    Some(TelemetrySample {
        tick,
        alt,
        vel,
        fuel,
        thrust,
        status,
    })
}

/// Auto-detects frame format based on tile characters.
pub fn detect_frame_format(frames: &[FrameEntry]) -> String {
    for f in frames {
        for row in &f.rows {
            if row
                .chars()
                .any(|c| matches!(c, 'P' | '=' | 'F' | 'o' | '^' | 'E'))
            {
                return "platformer".to_string();
            }
        }
    }
    "life".to_string()
}

/// Parses `@PPM <w> <h>` followed by P3 ASCII RGB values.
pub fn parse_ppm_block(stdout: &str) -> Option<VisualOutput> {
    let lines: Vec<&str> = stdout.lines().collect();
    let start_idx = lines.iter().position(|l| l.trim().starts_with("@PPM"))?;
    let header_rest = lines[start_idx].trim().strip_prefix("@PPM")?.trim();
    let mut hdr = header_rest.split_whitespace();
    let mut width: Option<usize> = hdr.next().and_then(|s| s.parse().ok());
    let mut height: Option<usize> = hdr.next().and_then(|s| s.parse().ok());

    // Collect numeric tokens from lines after @PPM (ignoring comments & optional "P3").
    let mut nums: Vec<u32> = Vec::new();
    let mut saw_p3 = false;
    for line in &lines[start_idx + 1..] {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('@') {
            break;
        }
        // Strip inline comments.
        let clean = trimmed.split('#').next().unwrap_or("");
        for tok in clean.split_whitespace() {
            if tok == "P3" {
                saw_p3 = true;
                continue;
            }
            if let Ok(v) = tok.parse::<u32>() {
                nums.push(v);
            } else if saw_p3 {
                // Non-numeric token after P3 ends the block.
                break;
            } else {
                // Unexpected non-numeric before P3 ends the block.
                break;
            }
        }
    }

    // If P3 header repeats dimensions (P3 \n w h \n maxval \n r g b ...), consume them.
    let mut idx = 0usize;
    if saw_p3 && nums.len() >= 3 {
        let maybe_w = nums[0] as usize;
        let maybe_h = nums[1] as usize;
        if let (Some(w), Some(h)) = (width, height) {
            if maybe_w == w && maybe_h == h {
                idx = 2;
            }
        } else {
            width = Some(maybe_w);
            height = Some(maybe_h);
            idx = 2;
        }
    }

    let w = width?;
    let h = height?;
    if w == 0 || h == 0 || w > MAX_PPM_DIM || h > MAX_PPM_DIM {
        return None;
    }

    let expected_channels = w.checked_mul(h)?.checked_mul(3)?;
    let max_val = if idx < nums.len() && nums.len().saturating_sub(idx + 1) >= expected_channels {
        let mv = nums[idx].clamp(1, 65535) as u16;
        idx += 1;
        mv
    } else if idx < nums.len() && nums[idx] == 255 && nums.len() >= idx + 1 + expected_channels {
        idx += 1;
        255
    } else {
        255
    };

    let available = nums.len().saturating_sub(idx);
    if available < expected_channels {
        return None;
    }

    let mut pixels = Vec::with_capacity(expected_channels);
    let scale = max_val as f32;
    for &raw in &nums[idx..idx + expected_channels] {
        let v = if max_val == 255 {
            raw.min(255) as u8
        } else {
            ((raw.min(max_val as u32) as f32 / scale) * 255.0).round() as u8
        };
        pixels.push(v);
    }

    Some(VisualOutput::Ppm {
        width: w,
        height: h,
        max_val,
        pixels,
    })
}

/// Scans stdout for `@FRAME`, `@PPM`, or `@TELEMETRY` structured outputs.
pub fn parse_visual_output(stdout: &str) -> Option<VisualOutput> {
    if stdout.contains("@FRAME") {
        let frames: Vec<FrameEntry> = stdout.lines().filter_map(parse_frame_line).collect();
        if !frames.is_empty() {
            let format = detect_frame_format(&frames);
            let width = frames[0].width;
            let height = frames[0].height;
            return Some(VisualOutput::Frames {
                format,
                width,
                height,
                frames,
            });
        }
    }

    if stdout.contains("@PPM") {
        if let Some(ppm) = parse_ppm_block(stdout) {
            return Some(ppm);
        }
    }

    if stdout.contains("@TELEMETRY") {
        let samples: Vec<TelemetrySample> =
            stdout.lines().filter_map(parse_telemetry_line).collect();
        if !samples.is_empty() {
            return Some(VisualOutput::Telemetry { samples });
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_platformer_frames_with_meta() {
        let out = "boot\n@FRAME 6 3 ......|..P.F.|====== score=3 coins=2 tick=7 status=PLAY\n";
        let vis = parse_visual_output(out).expect("expected visual");
        match vis {
            VisualOutput::Frames {
                format,
                width,
                height,
                frames,
            } => {
                assert_eq!(format, "platformer");
                assert_eq!(width, 6);
                assert_eq!(height, 3);
                assert_eq!(frames.len(), 1);
                assert_eq!(frames[0].meta.get("score").map(String::as_str), Some("3"));
                assert_eq!(
                    frames[0].meta.get("status").map(String::as_str),
                    Some("PLAY")
                );
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn parses_life_frames() {
        let out = "@FRAME 4 4 ....|.##.|.##.|.... gen=1\n";
        match parse_visual_output(out).expect("expected life visual") {
            VisualOutput::Frames { format, .. } => assert_eq!(format, "life"),
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn parses_ppm_p3_block() {
        let out = "@PPM 2 1\nP3\n2 1\n255\n255 0 128 10 20 30\n";
        match parse_visual_output(out).expect("expected ppm") {
            VisualOutput::Ppm {
                width,
                height,
                max_val,
                pixels,
            } => {
                assert_eq!(width, 2);
                assert_eq!(height, 1);
                assert_eq!(max_val, 255);
                assert_eq!(pixels, vec![255, 0, 128, 10, 20, 30]);
            }
            _ => panic!("wrong variant"),
        }
    }

    #[test]
    fn parses_telemetry() {
        let out = "@TELEMETRY 0 100.0 -2.5 50.0 10.0 DESCENT\n@TELEMETRY 1 97.5 -1.2 48.0 0.0 LANDED\n";
        match parse_visual_output(out).expect("expected telemetry") {
            VisualOutput::Telemetry { samples } => {
                assert_eq!(samples.len(), 2);
                assert_eq!(samples[0].tick, 0);
                assert_eq!(samples[1].status.as_deref(), Some("LANDED"));
            }
            _ => panic!("wrong variant"),
        }
    }
}
