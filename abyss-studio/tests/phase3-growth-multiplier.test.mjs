import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {compileChannelGrowth, recordPackagingBandit} from '../lib/growth-compiler.js';
import {consolidateChannelMemory, recallChannelHistory, runRepoGcScan} from '../lib/autodream.js';
import {planLocalization, runRobloxHeadlessCI} from '../lib/content-multiplier.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localFfmpeg = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffmpeg.exe');

test('Growth Compiler compiles outliers and Thompson Sampling penalizes high-CTR clickbait traps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-growth-'));
  try {
    fs.mkdirSync(path.join(dir, 'production/channels/test-ch'), {recursive: true});
    fs.mkdirSync(path.join(dir, 'data/channel-observations'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'production/channels/test-ch/checkpoint.json'), JSON.stringify({
      slug: 'test-ch', name: 'Test Channel', youtube_channel_id: 'UC1111111111111111111111',
      episode: 'T01', title: 'Test', status: 'sample', next: 'Next',
    }));
    fs.writeFileSync(path.join(dir, 'data/channel-observations/UC1111111111111111111111.json'), JSON.stringify({
      channel: 'UC1111111111111111111111',
      videos: [
        {id: 'vid00000001', title: 'Outlier Deep Mystery', status: 'public', views: 2500},
        {id: 'vid00000002', title: 'Normal Video A', status: 'public', views: 500},
        {id: 'vid00000003', title: 'Normal Video B', status: 'public', views: 450},
        {id: 'vid00000004', title: 'Weak Video', status: 'public', views: 100},
      ],
      tracking: {
        vid00000001: {milestones: {'24': {state: 'captured', views: 1200}, '48': {state: 'missed'}}},
      },
    }));

    // High CTR (12%) with bad 30s retention (22%) MUST be flagged & penalized as clickbait trap
    const trap = await recordPackagingBandit({
      channel: 'test-ch', archetype: 'dramatic-reaction', ctr: 0.12,
      watch_time_share: 0.5, retention_30s: 0.22, avd_pct: 0.5,
    }, {baseDataRoot: dir});
    assert.equal(trap.clickbait_trap, true);
    assert.equal(trap.won, false);
    assert.equal(trap.posterior.clickbait_penalties, 1);

    // Genuine strong watch-time + retention wins
    const winner = await recordPackagingBandit({
      channel: 'test-ch', archetype: 'engraving-question', ctr: 0.065,
      watch_time_share: 0.48, retention_30s: 0.68, avd_pct: 0.55,
    }, {baseDataRoot: dir});
    assert.equal(winner.clickbait_trap, false);
    assert.equal(winner.won, true);

    const plan = await compileChannelGrowth('test-ch', {baseDataRoot: dir, seed: 42});
    assert.equal(plan.public_videos_analyzed, 4);
    assert.equal(plan.outliers.length, 1);
    assert.equal(plan.outliers[0].id, 'vid00000001');
    assert.equal(plan.outliers[0].m48, null, 'Missed milestones must remain null, never coerced to 0');
    assert.equal(plan.packaging_bandit.exploit_best, 'engraving-question');
    assert.equal(plan.paid_api_spend_usd, 0);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('AutoDream consolidates deduplicated MEMORY.md, supports forensic history recall, and runs read-only GC scan', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-dream-'));
  try {
    const chDir = path.join(dir, 'production/channels/test-ch');
    fs.mkdirSync(path.join(chDir, 'history'), {recursive: true});
    fs.writeFileSync(path.join(chDir, 'checkpoint.json'), JSON.stringify({
      slug: 'test-ch', name: 'Test Channel', market: 'US', language: 'en-US',
      episode: 'T05', title: 'Current Episode', status: 'sample', next: 'Render full',
      decisions: ['Rule A: keep 30s hook tight.', 'rule a: keep 30s hook tight.', 'Rule B: use ivory engraving cover.'],
    }));
    fs.writeFileSync(path.join(chDir, 'history/2026-12-10-T03-deadbeef.json'), JSON.stringify({
      episode: 'T03', date: '2026-12-10', title: 'Giant Squid Forensic Clue',
    }));

    const res = await consolidateChannelMemory('test-ch', dir);
    assert.equal(res.ok, true);
    assert.equal(res.decisions_kept, 2, 'Duplicate case-insensitive decision must be deduplicated');
    assert.ok(res.lines <= 100);
    assert.ok(fs.existsSync(path.join(chDir, 'MEMORY.md')));

    const recall = await recallChannelHistory('test-ch', 'Forensic Clue', dir);
    assert.equal(recall.matches.length, 1);
    assert.equal(recall.matches[0].episode, 'T03');

    const gc = await runRepoGcScan(dir, studioRoot);
    assert.equal(gc.read_only, true);
    assert.ok(gc.findings.some(f => f.category === 'missing_workflow_md'));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('autoresearch_loop.py commits improvements, discards regressions, and hard-aborts if evaluator is tampered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-ar-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, {recursive: true});
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();
    git('init', '-b', 'main');
    git('config', 'user.email', 'ar@abyss.local');
    git('config', 'user.name', 'Autoresearch');

    const evalFile = path.join(repo, 'prepare_eval.py');
    fs.writeFileSync(evalFile, 'import json, pathlib\nval = float(pathlib.Path("param.txt").read_text().strip())\nprint(json.dumps({"score": val}))\n');
    const targetFile = path.join(repo, 'param.txt');
    fs.writeFileSync(targetFile, '0.5\n');
    const mutatorFile = path.join(repo, 'mutate.py');
    fs.writeFileSync(mutatorFile, 'import pathlib, sys\nstep = int(sys.argv[1])\nvals = {1: "0.85\\n", 2: "0.20\\n"}\npathlib.Path("param.txt").write_text(vals[step])\nprint(f"try-step-{step}")\n');
    git('add', '.');
    git('commit', '-m', 'init');

    const evalSha = createHash('sha256').update(fs.readFileSync(evalFile)).digest('hex');
    const tsv = path.join(dir, 'results.tsv');
    const loopScript = path.join(studioRoot, 'scripts/autoresearch_loop.py');

    const res = JSON.parse(execFileSync('python', [
      '-X', 'utf8', loopScript,
      '--repo', repo, '--evaluator', evalFile, '--evaluator-sha256', evalSha,
      '--target', 'param.txt',
      '--eval-cmd', 'python -X utf8 prepare_eval.py',
      '--mutate-cmd', 'python -X utf8 mutate.py {step}',
      '--results-tsv', tsv, '--tag', 'unit', '--max-iterations', '2',
    ], {encoding: 'utf8'}).trim());

    assert.equal(res.kept, 1);
    assert.equal(res.discarded, 1);
    assert.equal(res.best_score, 0.85);
    assert.equal(fs.readFileSync(targetFile, 'utf8').trim(), '0.85');
    const tsvText = fs.readFileSync(tsv, 'utf8');
    assert.match(tsvText, /\tkeep\t/);
    assert.match(tsvText, /\tdiscard\t/);

    // Tampering with immutable evaluator MUST trigger exit code 2 security abort
    fs.appendFileSync(evalFile, '# tampered\n');
    const tampered = spawnSync('python', [
      '-X', 'utf8', loopScript,
      '--repo', repo, '--evaluator', evalFile, '--evaluator-sha256', evalSha,
      '--target', 'param.txt', '--eval-cmd', 'python -X utf8 prepare_eval.py',
      '--mutate-cmd', 'python -X utf8 mutate.py {step}', '--results-tsv', tsv, '--max-iterations', '1',
    ], {encoding: 'utf8'});
    assert.equal(tampered.status, 2);
    assert.match(tampered.stderr, /SECURITY ABORT/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('CAS localization planner enforces 0 USD default, Shorts extractor crops 9:16 via FFmpeg, and Roblox headless CI validates director', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-mult-'));
  try {
    const fakeMaster = path.join(dir, 'master.mp4');
    if (fs.existsSync(localFfmpeg)) {
      execFileSync(localFfmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=1.0', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '1.0', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', fakeMaster]);
    } else {
      fs.writeFileSync(fakeMaster, 'FAKE-MASTER-BYTES');
    }

    const plan = await planLocalization({channel: 'abyss-fieldnotes', episode: 'S03E02', master: fakeMaster, markets: ['es-ES', 'pt-BR', 'ja-JP'], baseDataRoot: dir});
    assert.equal(plan.targets.length, 3);
    assert.equal(plan.paid_dubbing_enabled, false);
    assert.equal(plan.targets[0].re_render_footage, false);
    assert.equal(plan.targets[0].paid_dubbing_adapter, 'disabled_by_0usd_policy');

    if (fs.existsSync(localFfmpeg)) {
      const shortOut = path.join(dir, 'short-9x16.mp4');
      const shortRes = JSON.parse(execFileSync('python', [
        '-X', 'utf8', path.join(studioRoot, 'scripts/content_multiplier.py'),
        'extract-short', fakeMaster, '--start', '0', '--duration', '0.8',
        '--out', shortOut, '--mode', 'blur-bg', '--width', '180', '--height', '320',
      ], {encoding: 'utf8'}).trim());
      assert.equal(shortRes.ok, true);
      assert.equal(shortRes.resolution, '180x320');
      assert.ok(fs.statSync(shortOut).size > 500);
    }

    const realDirector = path.resolve(studioRoot, '../roblox_director');
    if (fs.existsSync(path.join(realDirector, 'setup_lighting.lua'))) {
      const ci = await runRobloxHeadlessCI(realDirector);
      assert.equal(ci.checked_lua, 7);
      assert.equal(ci.checked_json, 4);
      assert.equal(ci.passed, true, `Roblox headless CI issues: ${JSON.stringify(ci.issues)}`);
    } else {
      // Synthetic headless CI check: verify balanced Lua passes and broken Lua fails
      const mockDir = path.join(dir, 'mock-roblox');
      fs.mkdirSync(path.join(mockDir, 'demo'), {recursive: true});
      fs.mkdirSync(path.join(mockDir, 'assets/voice'), {recursive: true});
      for (const rel of ['setup_lighting.lua', 'character_rig.lua', 'director_timeline.lua', 'capture_bridge.lua', 'demo/scene.lua', 'demo/client.lua', 'demo/server.lua']) {
        fs.writeFileSync(path.join(mockDir, rel), 'local function ok()\n  if true then return 1 end\nend\n');
      }
      for (const rel of ['demo/story.json', 'demo/shot-table.json', 'demo/camera-template.json', 'demo/audio-settings.json']) {
        fs.writeFileSync(path.join(mockDir, rel), '{}');
      }
      fs.writeFileSync(path.join(mockDir, 'assets/voice/ref-24k.wav'), 'RIFF');
      fs.writeFileSync(path.join(mockDir, 'assets/voice/ref.txt'), 'test');
      const okCi = await runRobloxHeadlessCI(mockDir);
      assert.equal(okCi.passed, true);
      fs.writeFileSync(path.join(mockDir, 'demo/scene.lua'), 'local function broken()\n  if true then\n');
      const badCi = await runRobloxHeadlessCI(mockDir);
      assert.equal(badCi.passed, false);
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
