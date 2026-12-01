---
name: KONG invitation sender ownership
description: Sender boundaries and safe prerequisites for the existing KONG DJ invitation campaign.
---

The existing KONG DJ invitation campaign has one authorized sender: its original Apps Script. The app-side Gmail/Replit connection can verify an account, but attaching it does not wire it into Apps Script or make it a safe alternate sender. Do not send, resume, or create another campaign through the app's Gmail connection.

**Why:** The office panel records sender receipts and explicitly says Apps Script retains the only authorized send. Gmail access can include send permission, but that does not prove the original sender's installed code, quotas, or concurrency controls.

**How to apply:** Before resuming the existing campaign, inspect the current Apps Script source and installed version. Verify recipient controls, a rolling 400/24-hour cap, up to 50/hour, the minimum of provider and shared-mailbox quotas, and an atomic shared reservation across concurrent batches. Verify the authenticated Gmail profile matches `kongnightlifeapp@gmail.com`. Resume only through the existing sender and confirm its next receipt; never use Replit Gmail to duplicate it.
