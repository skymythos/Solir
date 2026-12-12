use std::io::{Read, Write};

use brotli::{CompressorWriter, Decompressor};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};

use crate::NativeModuleError;

pub const MAX_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_EXPANSION_RATIO: usize = 16;

const MIN_DECOMPRESSION_HEADROOM_BYTES: usize = 4096;
const STREAM_BUFFER_BYTES: usize = 4096;
const BROTLI_QUALITY: u32 = 4;
const BROTLI_LGWIN: u32 = 22;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
pub enum WireCompressionCodec {
    Gzip,
    Brotli,
}

fn max_allowed_decompressed_bytes(compressed_len: usize) -> usize {
    compressed_len
        .saturating_mul(MAX_EXPANSION_RATIO)
        .clamp(MIN_DECOMPRESSION_HEADROOM_BYTES, MAX_DECOMPRESSED_BYTES)
}

fn read_bounded_stream<R: Read>(
    reader: R,
    max_allowed: usize,
) -> Result<Vec<u8>, NativeModuleError> {
    let read_cap = u64::try_from(max_allowed.saturating_add(1)).unwrap_or(u64::MAX);
    let mut limited = reader.take(read_cap);
    let mut output = Vec::new();
    let mut chunk = [0u8; STREAM_BUFFER_BYTES];
    loop {
        let read_bytes = limited
            .read(&mut chunk)
            .map_err(|e| NativeModuleError::Crypto {
                message: format!("wire decompression failed: {e}"),
            })?;
        if read_bytes == 0 {
            break;
        }
        output.extend_from_slice(&chunk[..read_bytes]);
        if output.len() > max_allowed {
            return Err(NativeModuleError::WireLimitExceeded {
                message: format!("decompressed wire frame exceeded {max_allowed} byte limit"),
            });
        }
    }
    Ok(output)
}

#[uniffi::export]
pub fn compress_clef_frame(
    codec: WireCompressionCodec,
    input: Vec<u8>,
) -> Result<Vec<u8>, NativeModuleError> {
    if input.len() > MAX_DECOMPRESSED_BYTES {
        return Err(NativeModuleError::WireLimitExceeded {
            message: format!(
                "uncompressed wire frame exceeded {MAX_DECOMPRESSED_BYTES} byte limit"
            ),
        });
    }
    match codec {
        WireCompressionCodec::Gzip => {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            encoder
                .write_all(&input)
                .map_err(|e| NativeModuleError::Crypto {
                    message: format!("gzip compression failed: {e}"),
                })?;
            encoder.finish().map_err(|e| NativeModuleError::Crypto {
                message: format!("gzip finish failed: {e}"),
            })
        }
        WireCompressionCodec::Brotli => {
            let mut encoder = CompressorWriter::new(
                Vec::new(),
                STREAM_BUFFER_BYTES,
                BROTLI_QUALITY,
                BROTLI_LGWIN,
            );
            encoder
                .write_all(&input)
                .map_err(|e| NativeModuleError::Crypto {
                    message: format!("brotli compression failed: {e}"),
                })?;
            encoder.finish().map_err(|e| NativeModuleError::Crypto {
                message: format!("brotli finish failed: {e}"),
            })
        }
    }
}

#[uniffi::export]
pub fn decompress_clef_frame(
    codec: WireCompressionCodec,
    compressed: Vec<u8>,
) -> Result<Vec<u8>, NativeModuleError> {
    if compressed.is_empty() {
        return Err(NativeModuleError::Crypto {
            message: "compressed wire frame must not be empty".into(),
        });
    }
    let max_allowed = max_allowed_decompressed_bytes(compressed.len());
    match codec {
        WireCompressionCodec::Gzip => {
            let decoder = GzDecoder::new(compressed.as_slice());
            read_bounded_stream(decoder, max_allowed)
        }
        WireCompressionCodec::Brotli => {
            let decoder = Decompressor::new(compressed.as_slice(), STREAM_BUFFER_BYTES);
            read_bounded_stream(decoder, max_allowed)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_clef_payload() -> Vec<u8> {
        let mut payload = Vec::with_capacity(8192);
        for index in 0..128u32 {
            let entry = format!(
                "{{\"seq\":{},\"session\":\"sess-{:02x}\",\"op\":\"SYNC_DELTA_OP_ITEM_DELTA\",\"digest\":\"{:08x}{:08x}\"}}\n",
                index,
                index,
                index.wrapping_mul(2_654_435_761),
                index.wrapping_mul(2_246_822_519)
            );
            payload.extend_from_slice(entry.as_bytes());
        }
        payload
    }

    #[test]
    fn gzip_and_brotli_roundtrip_clef_frames() {
        let payload = sample_clef_payload();
        for codec in [WireCompressionCodec::Gzip, WireCompressionCodec::Brotli] {
            let compressed = compress_clef_frame(codec, payload.clone()).unwrap();
            assert!(!compressed.is_empty());
            assert!(compressed.len() < payload.len());
            let decompressed = decompress_clef_frame(codec, compressed).unwrap();
            assert_eq!(decompressed, payload);

            let empty_compressed = compress_clef_frame(codec, Vec::new()).unwrap();
            let empty_decompressed = decompress_clef_frame(codec, empty_compressed).unwrap();
            assert!(empty_decompressed.is_empty());
        }
    }

    #[test]
    fn anti_zip_bomb_rejects_high_expansion_ratio_payloads() {
        let bomb_plaintext = vec![0u8; 256 * 1024];
        for codec in [WireCompressionCodec::Gzip, WireCompressionCodec::Brotli] {
            let compressed = compress_clef_frame(codec, bomb_plaintext.clone()).unwrap();
            assert!(compressed.len() * MAX_EXPANSION_RATIO < bomb_plaintext.len());
            let result = decompress_clef_frame(codec, compressed);
            assert!(matches!(
                result,
                Err(NativeModuleError::WireLimitExceeded { .. })
            ));
        }
    }

    #[test]
    fn decompress_rejects_empty_and_corrupt_wire_frames() {
        for codec in [WireCompressionCodec::Gzip, WireCompressionCodec::Brotli] {
            assert!(matches!(
                decompress_clef_frame(codec, Vec::new()),
                Err(NativeModuleError::Crypto { .. })
            ));
            assert!(matches!(
                decompress_clef_frame(codec, vec![0xff, 0x00, 0xfe, 0x01, 0xab]),
                Err(NativeModuleError::Crypto { .. })
            ));
        }
    }
}
