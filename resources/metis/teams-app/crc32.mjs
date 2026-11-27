/** ISO-HDLC CRC-32, the checksum PNG chunks and stored zip entries use. */

const TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let crc = n
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  TABLE[n] = crc >>> 0
}

/**
 * @param {Buffer} data
 * @returns {number}
 */
export function crc32(data) {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
