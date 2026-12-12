// Local command identity. The browser surface uses a real engine without a DOM and stays on its normal write queue.
import { expect, test } from 'bun:test';
import { CommandIndex } from '../src/domain/command-index.ts';
import { nextCommand, NO_COMMAND, type ShellStep } from '../src/domain/shell.ts';
import type { Command, CommandId, Terminal } from '../src/browser-terminal/index.ts';
import { createTerminalScreen } from '../src/terminal-screen-emulator/index.ts';
import { headlessTerminal } from './headless-terminal.ts';

const options = { sessionId: 'build', epoch: 'a', capacity: 2 };
const osc = (body: string) => '\x1b]133;' + body + '\x07';
const start = osc('C;cmdline_url=bun%20test');
const fail = start + 'expected true\r\n' + osc('D;1');
const pass = start + osc('D;0');
const write = (term: Terminal, data: string | Uint8Array) => new Promise<void>(resolve => term.write(data, resolve));

test('equal timestamps and identical text do not determine identity, and metadata retention is bounded', () => {
  const index = new CommandIndex({ ...options, maxTextLength: 4 });
  let state = NO_COMMAND;
  function feed(step: ShellStep) {
    const next = nextCommand(state, step, 100);
    state = next.state;
    index.observe(step.kind, state, next.ended);
  }
  for (let i = 1; i <= 8; i++) {
    feed({ kind: 'output', commandLine: 'make' });
    expect(index.running?.id.ordinal).toBe(i);
    expect(index.last()?.id.ordinal).toBe(i > 1 ? i - 1 : undefined);
    feed({ kind: 'end', exitCode: i % 2, error: 'text' });
    const last = index.last()!;
    expect(last.commandLine).toBe('make');
    expect(last.error).toBe('text');
    expect(index.get({ ...last.id })).toBe(last);
    expect(index.get({ ...last.id, ordinal: i - 2 })).toBeUndefined();
    expect(index.get({ ...last.id, epoch: 'b' })).toBeUndefined();
    expect(index.get({ ...last.id, sessionId: 'other' })).toBeUndefined();
  }
  expect(index.last({ outcome: 'failed' })?.id.ordinal).toBe(7);
  feed({ kind: 'output', commandLine: 'longer' });
  feed({ kind: 'end', exitCode: null, error: 'longer' });
  expect(index.last()).toMatchObject({ commandLine: null, error: null, outcome: 'unknown' });
  expect(index.last({ outcome: 'failed' })).toBeUndefined();
  expect(Object.isFrozen(index.last())).toBe(true);
  expect(Object.isFrozen(index.last()?.id)).toBe(true);
});

test('tracking rejects missing identity and invalid retention limits', () => {
  for (const override of [{ sessionId: '' }, { epoch: ' ' }]) {
    expect(() => new CommandIndex({ ...options, ...override })).toThrow(TypeError);
  }
  for (const capacity of [0, -1, 1.2, NaN, Infinity, 2 ** 32]) {
    expect(() => new CommandIndex({ ...options, capacity })).toThrow(RangeError);
  }
  expect(() => new CommandIndex({ ...options, maxTextLength: -1 })).toThrow(RangeError);
});

test('two commands in one write have distinct IDs before onCommandEnd and survive scrolling and reflow', async () => {
  const term = await headlessTerminal();
  try {
    expect(term.commands).toBeUndefined();
    const commands = term.trackCommands(options);
    expect(term.commands).toBe(commands);
    expect(() => term.trackCommands(options)).toThrow();
    const events: Command[] = [];
    const ids: CommandId[] = [];
    term.onCommandEnd(event => {
      events.push(event);
      ids.push(commands.last()!.id);
    });
    await write(term, fail + pass);
    expect(ids).toEqual([1, 2].map(ordinal => ({ sessionId: 'build', epoch: 'a', ordinal })));
    expect(events.map(event => event.commandLine)).toEqual(['bun test', 'bun test']);
    expect(events[0]).not.toHaveProperty('id');
    expect(commands.running).toBeUndefined();
    expect(commands.last()?.outcome).toBe('succeeded');
    const failure = commands.last({ outcome: 'failed' })!;
    expect(failure).toMatchObject({
      id: ids[0], commandLine: null, exitCode: 1,
      output: { kind: 'unavailable', reason: 'not-captured' },
    });
    expect(failure.endedAt).toBe(events[0].endedAt);
    await write(term, 'unrelated\r\n'.repeat(20_000));
    term.resize(40, 24);
    expect(term.getScrollbackLength()).toBe(0);
    expect(commands.get(ids[0])).toBe(failure);
    await write(term, pass);
    expect(commands.get(ids[0])).toBeUndefined();
    expect(commands.last({ outcome: 'failed' })).toBeUndefined();
  } finally { term.dispose(); }
});

test('split steps, orphan ends, redraws, interruptions and missing status do not fabricate failures', async () => {
  const term = await headlessTerminal();
  try {
    await write(term, start);
    const commands = term.trackCommands({ ...options, capacity: 3, maxTextLength: 30 });
    await write(term, osc('D;5') + osc('D;5') + start.slice(0, -1));
    expect(commands.last()).toBeUndefined();
    expect(commands.running).toBeUndefined();
    await write(term, start.slice(-1) + osc('A') + osc('A') + osc('B'));
    const original = commands.running!;
    expect(original.commandLine).toBe('bun test');
    await write(term, osc('C') + osc('D'));
    expect(commands.get(original.id)).toMatchObject({ outcome: 'interrupted', exitCode: null, endedAt: null });
    expect(commands.last()).toMatchObject({ outcome: 'unknown', commandLine: null, exitCode: null });
    expect(commands.last({ outcome: 'failed' })).toBeUndefined();
    await write(term, new TextEncoder().encode(start + osc('D;-1')));
    expect(commands.last({ outcome: 'failed' })?.exitCode).toBe(-1);
  } finally { term.dispose(); }
});

test('reset, a new epoch and disposal invalidate old references including an unfinished command', async () => {
  const term = await headlessTerminal();
  try {
    const before = term.trackCommands(options);
    await write(term, fail + start);
    const oldId = before.last()!.id;
    term.reset();
    expect(before.last()).toBeUndefined();
    expect(before.running).toBeUndefined();
    expect(term.commands).toBeUndefined();
    const after = term.trackCommands({ ...options, epoch: 'b' });
    await write(term, osc('D;2') + pass);
    expect(after.get(oldId)).toBeUndefined();
    expect(after.last()?.id.ordinal).toBe(oldId.ordinal);
    after.dispose();
    after.dispose();
    expect(term.commands).toBeUndefined();
    const third = term.trackCommands({ ...options, epoch: 'c' });
    await write(term, fail);
    term.dispose();
    expect(third.last()).toBeUndefined();
    expect(term.commands).toBeUndefined();
    expect(() => term.trackCommands(options)).toThrow();
  } finally { term.dispose(); }
});

test('a queued replay or snapshot ends local observation exactly at the attachment boundary', async () => {
  const screen = await createTerminalScreen();
  try {
    screen.write(fail);
    for (const data of [screen.replay(), screen.snapshot()]) {
      const term = await headlessTerminal();
      try {
        const old = term.trackCommands(options);
        const earlier = new Promise<number | undefined>(resolve => term.write(fail, () => resolve(old.last()?.id.ordinal)));
        const attachment = new Promise<void>(resolve => term.showAttachment(data, resolve));
        expect(await earlier).toBe(1);
        await attachment;
        expect(old.last()).toBeUndefined();
        expect(term.commands).toBeUndefined();
        const next = term.trackCommands({ ...options, epoch: 'b' });
        expect(next.last()).toBeUndefined();
        await write(term, pass);
        expect(next.last({ outcome: 'failed' })).toBeUndefined();
      } finally { term.dispose(); }
    }
  } finally { screen.dispose(); }
});
