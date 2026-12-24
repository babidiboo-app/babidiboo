// The fake "computer's DNS" of scripts/check-dns-leaks.sh: listens on 127.0.0.1:53 (UDP and TCP),
// writes one JSON line per question to the log file and refuses every one of them, so nothing
// that leaks can work either.
// node fake-dns.mjs <log file>
import { createSocket } from 'node:dgram'
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:net'

const logFile = process.argv[2]
if (!logFile) {
  console.error('usage: node fake-dns.mjs <log file>')
  process.exit(2)
}

const TYPES = { 1: 'A', 28: 'AAAA', 5: 'CNAME', 12: 'PTR', 15: 'MX', 16: 'TXT', 33: 'SRV', 64: 'SVCB', 65: 'HTTPS' }

/** Name and type of the first question, and where the question ends. */
function question(packet) {
  const labels = []
  let at = 12
  while (at < packet.length && packet[at] !== 0) {
    const length = packet[at]
    labels.push(packet.subarray(at + 1, at + 1 + length).toString('latin1'))
    at += 1 + length
  }
  const type = packet.length >= at + 3 ? packet.readUInt16BE(at + 1) : 0
  return { name: labels.join('.'), type: TYPES[type] ?? String(type), end: Math.min(packet.length, at + 5) }
}

/** REFUSED, same id, the question echoed back. */
function refuse(packet, end) {
  const answer = Buffer.from(packet.subarray(0, end))
  answer[2] = 0x80 | (packet[2] & 0x01) // QR, keep RD
  answer[3] = 0x05 // RCODE REFUSED
  answer.writeUInt16BE(packet.readUInt16BE(4) > 0 ? 1 : 0, 4)
  answer.writeUInt32BE(0, 6)
  answer.writeUInt16BE(0, 10)
  return answer
}

function record(proto, packet) {
  if (packet.length < 12) return null
  const q = question(packet)
  appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), proto, name: q.name, type: q.type })}\n`)
  return refuse(packet, q.end)
}

const udp = createSocket('udp4')
udp.on('message', (packet, from) => {
  const answer = record('udp', packet)
  if (answer) udp.send(answer, from.port, from.address)
})
// Says "listening" once both the UDP and the TCP socket are bound.
let bound = 0
const ready = () => ++bound === 2 && console.log('fake-dns: listening on 127.0.0.1:53')
udp.bind(53, '127.0.0.1', ready)

createServer((socket) => {
  let buffered = Buffer.alloc(0)
  socket.on('error', () => socket.destroy())
  socket.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk])
    while (buffered.length >= 2 && buffered.length >= 2 + buffered.readUInt16BE(0)) {
      const packet = buffered.subarray(2, 2 + buffered.readUInt16BE(0))
      buffered = buffered.subarray(2 + packet.length)
      const answer = record('tcp', packet)
      if (!answer) continue
      const length = Buffer.alloc(2)
      length.writeUInt16BE(answer.length)
      socket.write(Buffer.concat([length, answer]))
    }
  })
}).listen(53, '127.0.0.1', ready)
