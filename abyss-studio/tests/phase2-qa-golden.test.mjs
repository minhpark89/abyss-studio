import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {runQaFunnel} from '../lib/qa-funnel.js';
import {createTelemetryTracer} from '../lib/telemetry-tracer.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localFfmpeg = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffmpeg.exe');

test('3-tier local QA funnel passes clean animated video, catches black frames and full-bleed bottom gaps at 0 USD', async t => {
  if (!fs.existsSync(localFfmpeg)) {
    t.skip('Local studio ffmpeg.exe not present in this checkout');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-qa-'));
  try {
    const cleanMp4 = path.join(dir, 'clean.mp4');
    const blackMp4 = path.join(dir, 'black.mp4');
    const gapMp4 = path.join(dir, 'gap.mp4');

    // Clean animated testsrc2 video (changing frames, full-bleed)
    execFileSync(localFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cleanMp4]);
    // Pure black video (triggers black_frame)
    execFileSync(localFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blackMp4]);
    // Bright animated top with pure black 16px bottom gap (triggers full_bleed_bottom_gap)
    execFileSync(localFfmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x164:r=24:d=1.2',
      '-vf', 'pad=320:180:0:0:black', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', gapMp4,
    ]);

    const tracer = createTelemetryTracer({traceFile: path.join(dir, 'traces.jsonl')});

    const cleanRes = await runQaFunnel({video: cleanMp4, timestamps: [0.6], checkFullBleed: true, tracer});
    assert.equal(cleanRes.passed, true, `Clean video should pass QA: ${JSON.stringify(cleanRes.tier2.repair_plan)}`);
    assert.equal(cleanRes.tier2.paid_vlm_enabled, false);
    assert.equal(cleanRes.tier2.paid_vlm_status, 'disabled_by_0usd_policy');

    const blackRes = await runQaFunnel({video: blackMp4, timestamps: [0.6], tracer});
    assert.equal(blackRes.passed, false);
    assert.ok(blackRes.tier2.repair_plan.some(d => d.code === 'black_frame'));

    const gapRes = await runQaFunnel({video: gapMp4, timestamps: [0.6], checkFullBleed: true, tracer});
    assert.equal(gapRes.passed, false);
    assert.ok(gapRes.tier2.repair_plan.some(d => d.code === 'full_bleed_bottom_gap'));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('failure_scanner.py clusters hook blocks, infra ConversationErrorEvents, and error spans accurately', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-scan-'));
  try {
    fs.mkdirSync(path.join(dir, 'data/session-trees'), {recursive: true});
    fs.mkdirSync(path.join(dir, 'data/telemetry'), {recursive: true});

    fs.writeFileSync(path.join(dir, 'data/codex-hooks-audit.jsonl'), [
      JSON.stringify({at: '2026-12-14T00:00:00Z', event: 'PreToolUse', outcome: 'blocked', channel: 'robolox', detail: "Phiên kênh 'robolox' không được sửa tệp trong kênh 'abyss-fieldnotes'."}),
      JSON.stringify({at: '2026-12-14T00:01:00Z', event: 'PreToolUse', outcome: 'blocked', channel: 'robolox', detail: "Phiên kênh 'robolox' không được sửa tệp trong kênh 'second-bell'."}),
      JSON.stringify({at: '2026-12-14T00:02:00Z', event: 'PreToolUse', outcome: 'blocked', channel: null, detail: 'Chặn tự động push/publish/release.'}),
    ].join('\n') + '\n');

    fs.writeFileSync(path.join(dir, 'data/session-trees/robolox-RB014.jsonl'), [
      JSON.stringify({at: '2026-12-14T00:03:00Z', kind: 'ConversationErrorEvent', item_id: 'assets_and_takes', payload: {error: 'HTTP 502'}}),
      JSON.stringify({at: '2026-12-14T00:04:00Z', kind: 'AgentErrorEvent', item_id: 'qa_funnel', payload: {error: 'black_frame'}}),
    ].join('\n') + '\n');

    fs.writeFileSync(path.join(dir, 'data/telemetry/traces.jsonl'), [
      JSON.stringify({at: '2026-12-14T00:05:00Z', name: 'qa.funnel', status: 'error', error: '1 QA defect'}),
    ].join('\n') + '\n');

    const raw = execFileSync('python', [
      '-X', 'utf8', path.join(studioRoot, 'scripts/failure_scanner.py'), '--data-root', dir,
    ], {encoding: 'utf8'});
    const report = JSON.parse(raw);
    assert.equal(report.total_incidents, 6);
    assert.equal(report.taxonomy[0].category, 'cross_channel_violation');
    assert.equal(report.taxonomy[0].count, 2);
    assert.ok(report.taxonomy.some(t => t.category === 'infra_conversation_error' && t.count === 1));
    assert.ok(report.taxonomy.some(t => t.category === 'span_error:qa.funnel' && t.count === 1));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
