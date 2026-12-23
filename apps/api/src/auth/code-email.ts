/**
 * The sign-in code email. Email apps ignore most CSS, so styles stay inline and
 * layout uses tables. [[...]] is filled in by email.ts.
 */
export const subject = '[[CODE]] is your [[APP_NAME]] code'

export const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border-radius:16px;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<tr><td style="font-size:20px;font-weight:700;color:[[COLOR]];padding-bottom:24px;">[[APP_NAME]]</td></tr>
<tr><td style="font-size:16px;color:#3f3f46;padding-bottom:12px;">Here's your code:</td></tr>
<tr><td style="font-size:36px;font-weight:700;letter-spacing:8px;color:#18181b;padding-bottom:12px;">[[CODE]]</td></tr>
<tr><td style="font-size:16px;color:#3f3f46;padding-bottom:24px;">It works for [[MINUTES]] minutes.</td></tr>
<tr><td style="border-top:1px solid #e4e4e7;padding-top:16px;font-size:13px;line-height:1.5;color:#71717a;">Didn't ask for this? Someone may have typed your email by mistake. You can safely ignore it.</td></tr>
</table></td></tr></table></body></html>`
