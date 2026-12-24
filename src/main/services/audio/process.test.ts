import { describe, expect, it } from 'vitest'
import { isAbortError, runProcess } from './process'

const node = (code: string) => ({ command: process.execPath, args: ['-e', code] })

describe('running a helper program', () => {
  it('gives its output line by line, and its exit code', async () => {
    const out: string[] = []
    const err: string[] = []
    const code = await runProcess({
      ...node('process.stdout.write("one\\ntwo\\n"); console.error("bad"); process.exit(3)'),
      onStdoutLine: (line) => out.push(line),
      onStderrLine: (line) => err.push(line)
    })
    expect([code, out, err]).toEqual([3, ['one', 'two'], ['bad']])
  })

  it('passes the extra environment on', async () => {
    const out: string[] = []
    await runProcess({ ...node('console.log(process.env.BABI_TEST)'), env: { BABI_TEST: 'hello' }, onStdoutLine: (line) => out.push(line) })
    expect(out).toEqual(['hello'])
  })

  it('rejects when the program does not exist', async () => {
    await expect(runProcess({ command: '/nonexistent/yt-dlp', args: [] })).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stops a running program when aborted, and rejects as aborted', async () => {
    const controller = new AbortController()
    const started = Promise.withResolvers<void>()
    const running = runProcess({
      ...node('console.log("up"); setInterval(() => {}, 1000)'),
      signal: controller.signal,
      onStdoutLine: () => started.resolve()
    })
    await started.promise
    controller.abort()
    const error = await running.then(
      () => undefined,
      (e: unknown) => e
    )
    expect(isAbortError(error)).toBe(true)
  })

  it('does not start when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const error = await runProcess({ ...node('console.log("never")'), signal: controller.signal }).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(isAbortError(error)).toBe(true)
  })
})
