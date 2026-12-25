/* Real Headed Playwright Private-Draft Adapter for YouTube Studio.
 * SAFETY INVARIANT: Selects ONLY "Private" ("Riêng tư") — NEVER selects Public/Unlisted or clicks Publish!
 * Immediately stops on Google login / 2FA / passkey / reCAPTCHA via ctx.assertSafeSession(). */
import fs from 'node:fs';

async function humanPause(page, minMs = 550, maxMs = 1100) {
  const ms = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
  await page.waitForTimeout(ms);
}

export async function runYouTubeStudioDraftAdapter(page, ctx, {
  mediaAbsPath = '',
  title = '',
  description = '',
  existingDraftUrl = '',
} = {}) {
  await ctx.assertSafeSession();
  await humanPause(page, 700, 1200);

  // If targeting an already-uploaded private draft edit page, hand off cleanly for Test & Compare covers / disclosure
  if (existingDraftUrl && /\/video\/[\w-]+\/edit/.test(page.url() || existingDraftUrl)) {
    return {
      ok: true,
      status: 'draft_ready',
      visibility: 'private',
      humanPublishGate: true,
      fileAttached: false,
      externalUrl: page.url() || existingDraftUrl,
      handoffUrl: ctx.handoffUrl,
      profileId: ctx.profileId,
      message: 'Đã mở trang chỉnh sửa Nháp Riêng tư YouTube Studio (chủ kênh thả 3 bìa Test & Compare & tick Synthetic Content).',
    };
  }

  let fileAttached = false;
  if (mediaAbsPath && fs.existsSync(mediaAbsPath)) {
    const fileInput = page.locator('input[type="file"][name="Filedata"], input[type="file"]').first();
    if (await fileInput.count() > 0) {
      await fileInput.setInputFiles(mediaAbsPath, {timeout: 20000});
      fileAttached = true;
      await humanPause(page, 1800, 2600);
      await ctx.assertSafeSession();
    }
  }

  // Fill Title & Description if upload dialog textboxes are visible
  if (fileAttached && title) {
    const titleBox = page.locator('#title-textarea #textbox, [aria-label*="Add a title"], [aria-label*="Thêm tiêu đề"]').first();
    if (await titleBox.isVisible().catch(() => false)) {
      await titleBox.click().catch(() => {});
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.insertText(String(title).slice(0, 100));
      await humanPause(page, 400, 800);
    }
  }
  if (fileAttached && description) {
    const descBox = page.locator('#description-textarea #textbox, [aria-label*="Tell viewers"], [aria-label*="Giới thiệu"]').first();
    if (await descBox.isVisible().catch(() => false)) {
      await descBox.click().catch(() => {});
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.insertText(String(description).slice(0, 5000));
      await humanPause(page, 400, 800);
    }
  }

  // Navigate to Visibility step ONLY to select Private — NEVER select Public or click Publish!
  let privateSelected = false;
  if (fileAttached) {
    const visibilityStep = page.locator('#step-badge-3, button[test-id="REVIEW"]').first();
    if (await visibilityStep.isVisible().catch(() => false)) {
      await visibilityStep.click().catch(() => {});
      await humanPause(page, 800, 1300);
      await ctx.assertSafeSession();
    }
    const privateRadio = page.locator('tp-yt-paper-radio-button[name="PRIVATE"]').first();
    if (await privateRadio.isVisible().catch(() => false)) {
      await privateRadio.click().catch(() => {});
      await humanPause(page, 500, 900);
      privateSelected = await privateRadio.evaluate(el => (
        el.getAttribute('aria-checked') === 'true'
        || el.checked === true
        || el.hasAttribute('checked')
      )).catch(() => false);
    }
    // Click Save ONLY when Private radio is explicitly verified selected AND button text is strictly Save (never Publish/Schedule)!
    if (privateSelected) {
      const doneBtn = page.locator('#done-button').first();
      if (await doneBtn.isVisible().catch(() => false) && await doneBtn.isEnabled().catch(() => false)) {
        const btnText = await doneBtn.innerText().catch(() => '');
        const btnAria = await doneBtn.getAttribute('aria-label').catch(() => '');
        const label = `${btnText || ''} ${btnAria || ''}`.trim();
        const isSafeSaveLabel = /\b(?:save|lưu)\b/i.test(label)
          && !/(?:publish|xuất bản|công khai|schedule|lên lịch)/i.test(label);
        if (isSafeSaveLabel) {
          await doneBtn.click().catch(() => {});
          await humanPause(page, 1200, 1800);
          await ctx.assertSafeSession();
          return {
            ok: true,
            status: 'draft_ready',
            visibility: 'private',
            humanPublishGate: true,
            fileAttached: true,
            privateSelected: true,
            externalUrl: page.url(),
            handoffUrl: ctx.handoffUrl,
            profileId: ctx.profileId,
            message: 'Đã lưu Nháp Riêng tư (Private) trên YouTube Studio bằng Chrome riêng.',
          };
        }
      }
    }
  }

  const screenshotPath = await ctx.captureScreenshot(`${ctx.channel}-youtube-studio-review`);
  return {
    ok: true,
    status: 'needs_human',
    code: 'NEEDS_HUMAN_REVIEW',
    visibility: 'private',
    humanPublishGate: true,
    fileAttached,
    privateSelected,
    screenshotPath,
    externalUrl: page.url(),
    handoffUrl: ctx.handoffUrl,
    profileId: ctx.profileId,
    message: fileAttached
      ? 'Đã nạp MP4 vào YouTube Studio — dừng an toàn để chủ kênh kiểm tra mục Riêng tư (Private) và bấm Lưu.'
      : 'Đã mở YouTube Studio trên Chrome riêng sạch phiên để chủ kênh hoàn tất Nháp.',
  };
}
