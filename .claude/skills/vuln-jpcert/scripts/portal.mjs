#!/usr/bin/env node
// For the Orca browser only. Fills the 自社製品届出 form and, above all, compares
// what the page then holds with the source text. It never clicks anything.
// Usage and the text format: ../references/portal-browser.md
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ORCA = process.env.ORCA_CLI_COMMAND || 'orca';
// The page has no maxlength attribute, so the limit written on it is kept here.
const MAX_CHARS = { '#vendor_notification_title': 255 };

/** The filing screen, or a local practice form. */
const isAllowed = (url) => {
  const { origin, hostname, pathname } = new URL(url);
  if (hostname === '127.0.0.1' || hostname === 'localhost') return true;
  return origin === 'https://form.jvn.jp' && pathname === '/notification/new';
};

const norm = (s) => s.replace(/\r\n/g, '\n').replace(/\s+$/, '');

function readFields(file) {
  const out = new Map();
  let lines = null;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const heading = line.match(/^### (.+)$/)?.[1].trim();
    if (heading) {
      if (out.has(heading)) throw new Error(`duplicate heading: ${heading}`);
      lines = [];
      out.set(heading, lines);
    } else {
      lines?.push(line);
    }
  }
  return new Map([...out].map(([k, v]) => [k, v.join('\n').trim()]));
}

/** One target per selector. Every heading must be placed and have a text. */
function targets(fields, map) {
  const missing = Object.keys(map).filter((k) => !fields.get(k));
  if (missing.length)
    throw new Error(`missing or empty in the text: ${missing.join(', ')}`);
  const unplaced = [...fields.keys()].filter((k) => !(k in map));
  if (unplaced.length)
    throw new Error(`no field for these headings: ${unplaced.join(', ')}`);

  const bySelector = Map.groupBy(Object.keys(map), (k) => map[k]);
  return [...bySelector].map(([selector, headings]) => ({
    selector,
    headings,
    value:
      headings.length === 1
        ? fields.get(headings[0])
        : headings.map((k) => `【${k}】\n${fields.get(k)}`).join('\n\n'),
  }));
}

function orca(args, input) {
  let result;
  // Orca refuses input while its user is typing: nothing was sent, so retry.
  for (let i = 0; i < 20; i++) {
    result = spawnSync(ORCA, ['browser', ...args], {
      input,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    });
    const busy = /browser_user_composing|browser_focus_guard_unavailable/.test(
      `${result.stdout}${result.stderr}`,
    );
    if (result.status === 0 || !busy) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || String(result.error));
    throw new Error(`orca browser ${args[0]} failed: ${detail.slice(0, 500)}`);
  }
  return result.stdout;
}

function readPage(page, url, selector) {
  const expression = `(()=>{const n=document.querySelectorAll(${JSON.stringify(selector)});return JSON.stringify({count:n.length,value:n[0]?.value??''})})()`;
  const { result } = JSON.parse(
    orca(['eval', '--page', page, '--expect-url', url, '--expression', expression, '--json']),
  );
  return JSON.parse(typeof result === 'string' ? result : (result.result ?? result.value));
}

const [command, ...args] = process.argv.slice(2);

if (command === 'fields') {
  for (const [heading, value] of readFields(args[0])) {
    console.log(`${heading}\t${[...value].length} chars\t${value.split('\n').length} lines`);
  }
} else if (command === 'fill' || command === 'verify') {
  const [page, url, textFile, mapFile] = args;
  if (!isAllowed(url)) throw new Error(`refusing to touch ${url}`);
  const map = JSON.parse(readFileSync(mapFile, 'utf8'));
  const list = targets(readFields(textFile), map);

  const tooLong = list.filter((t) => [...t.value].length > MAX_CHARS[t.selector]);
  if (tooLong.length) {
    throw new Error(
      tooLong
        .map((t) => `${t.headings.join(' + ')}: longer than ${MAX_CHARS[t.selector]}`)
        .join('; '),
    );
  }

  for (const { selector, headings, value } of list) {
    if (command === 'fill') {
      orca(['fill', '--page', page, '--expect-url', url, '--selector', selector, '--value-stdin', '--json'], value);
    }
    const got = readPage(page, url, selector);
    const ok = got.count === 1 && norm(got.value) === norm(value);
    if (!ok) process.exitCode = 1;
    console.log(
      `${ok ? 'OK' : 'NG'}  ${headings.join(' + ')}  text ${[...value].length} / page ${[...got.value].length}${got.count === 1 ? '' : ` / ${got.count} elements match`}`,
    );
  }
} else {
  console.error('usage: portal.mjs fields <text.md> | fill|verify <pageId> <url> <text.md> <map.json>');
  process.exitCode = 2;
}
