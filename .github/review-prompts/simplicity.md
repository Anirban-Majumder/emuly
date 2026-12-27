# Simplicity

Find the smallest diff that preserves the issue's requirements and safeguards.

- Identify unrelated edits, duplicated rules, unused exports and abstractions
  with no clear caller. Look for an existing helper that already fits.
- Check for unnecessary network trips, repeated work or extra dependencies.
- For each proposed removal, explain what still covers the behavior and which
  tests should stay. Preserve compatibility, security checks and useful evidence.
- Skip style preferences that have no practical impact.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
