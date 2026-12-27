# Verification

Identify the claim each test or experiment is supposed to establish. Look for
a realistic broken implementation that would still pass.

- Check whether expected values come from the code under test or mocks bypass
  the behavior being claimed. Suggest a concrete failing input or assertion.
- Check whether a wording-only change would break a behavior test.
- For documented examples, trace the command to the actual request and reply.
- Compare baseline and branch conditions, revisions, sample sizes and failures.
  Name any result that cannot be reproduced from the instructions.
- Distinguish what you inspected from what you independently reproduced.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
