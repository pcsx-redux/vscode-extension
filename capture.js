'use strict'

const vscode = require('vscode')
const { spawn, execFile } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')

// As much of the output as is kept, in characters. The oldest goes first.
const limit = 1 << 20

// Runs command lines one after the other, until one fails. What they print is
// shown in a terminal and kept, which the terminals of VS Code don't allow.
class CapturedRun {
  constructor (steps) {
    this.steps = steps
    this.output = ''
    // Characters that are no longer in the output.
    this.dropped = 0
    this.exitCode = undefined
    // Where the output of each step starts.
    this._starts = []
    this.done = new Promise((resolve) => {
      this._resolve = resolve
    })
    this._write = new vscode.EventEmitter()
    this._close = new vscode.EventEmitter()
    this.terminal = {
      onDidWrite: this._write.event,
      onDidClose: this._close.event,
      open: () => this._run(),
      // The user closed the terminal.
      close: () => this.kill()
    }
  }

  get running () {
    return this.exitCode === undefined
  }

  // Everything printed so far, counted from the start of the run.
  get length () {
    return this.dropped + this.output.length
  }

  since (position) {
    return this.output.slice(Math.max(0, position - this.dropped))
  }

  // The output of each step that ran, with the step's folder.
  sections () {
    return this._starts.map(({ cwd, position }, index) => ({
      cwd,
      text: this.since(position).slice(
        0,
        // None, if all of it was dropped.
        Math.max(
          0,
          (this._starts[index + 1]?.position ?? this.length) -
            Math.max(position, this.dropped)
        )
      )
    }))
  }

  kill () {
    this._killed = true
    const child = this._child
    // It may not have been started yet.
    if (!child) {
      this._finish(-1)
      return
    }
    if (!child.pid || !this.running) return
    // What a program started can outlive it, and keep its output open.
    setTimeout(() => this._finish(-1), 7000).unref()
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {})
      return
    }
    // The whole group, as make has children of its own.
    const signal = (name) => {
      try {
        process.kill(-child.pid, name)
      } catch {
        // It has ended.
      }
    }
    signal('SIGTERM')
    setTimeout(() => {
      if (this.running) signal('SIGKILL')
    }, 5000).unref()
  }

  _print (text) {
    this.output += text
    if (this.output.length > limit) {
      const excess = this.output.length - limit
      this.output = this.output.slice(excess)
      this.dropped += excess
    }
    this._show(text)
  }

  _show (text) {
    this._write.fire(text.replace(/\r?\n/g, '\r\n'))
  }

  _finish (code) {
    if (!this.running) return
    this.exitCode = code
    this._resolve(code)
    this._close.fire(code > 0 ? code : undefined)
  }

  async _run () {
    let code = 0
    for (const step of this.steps) {
      if (this._killed) break
      this._show(`> ${step.text}\n`)
      this._starts.push({ cwd: step.cwd, position: this.length })
      code = await this._runStep(step)
      if (code !== 0) break
    }
    this._finish(this._killed ? -1 : code)
  }

  _runStep (step) {
    return new Promise((resolve) => {
      let child
      const options = {
        cwd: step.cwd,
        env: { ...process.env, ...step.env },
        shell: step.shell === true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      }
      try {
        child = spawn(step.command, step.args || [], options)
      } catch (error) {
        // An argument or a variable that no program can be given.
        this._print(error.message + '\n')
        resolve(127)
        return
      }
      this._child = child
      for (const stream of [child.stdout, child.stderr]) {
        const decoder = new StringDecoder('utf8')
        stream.on('data', (data) => this._print(decoder.write(data)))
      }
      let failure
      child.on('error', (error) => {
        failure = error
        this._print(error.message + '\n')
        // Without a process there is no close event.
        if (!child.pid) resolve(127)
      })
      child.on('close', (code) => resolve(failure ? 127 : (code ?? -1)))
    })
  }
}

exports.CapturedRun = CapturedRun
