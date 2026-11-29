# Optional owner name in B2B cases (#67)

Keep the optional owner-name editor in the case detail view as well as New Case.
Veterinarians can add, correct, or clear a name on an existing case without
requiring a patient owner to register or sign in. No owner email or consent
fields are reintroduced.

The existing `test_b2b_transition.py` coverage verifies case creation without
owner details, optional names, ignored legacy owner email fields, setting and
clearing the name later, and report-ready email delivery to the submitting vet.

Issue #84 was already closed when checked on 2026-11-29. Its original owner-email
link flow is no longer the B2B report delivery path: current notification links
open the signed-in application for the submitting veterinarian.
