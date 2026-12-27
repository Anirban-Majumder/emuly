# Integration

Start with a real caller and trace the changed behavior end to end. Name the
entry point, intermediate handlers and observable result for each affected path.

- Follow dashboard actions or CLI flags through request construction, API
  validation, authorization, feature checks and the runner where applicable.
- Check whether an earlier guard, cache or fallback bypasses the new code.
  Search for production callers of each new helper.
- Trace both success and failure back to the user. Check what the UI displays,
  what the CLI prints and whether suggested alternatives actually work.
- Give one concrete request or interaction that would expose a disconnected path.
  Identify any layer you could not verify.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
