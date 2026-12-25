# Gaps (engine)

- `WhatsAppBusinessAccountToNumberCurrentStatus`, `ApplicationSubscriptions`, `WhatsAppApplication`, and `WhatsAppBusinessHSM` are referenced as return types in source 1 (`facebook-business-sdk-codegen/api_specs/specs`) but their object JSON files are absent. Minimal structural definitions were added in `spec/additions/`.
- `WhatsAppBusinessPhoneNumber` is absent from source 1. Its fields and edges were merged from source 2 (`business-messaging-api_v23.0.yaml`) and the phone number reference pages via `spec/additions/whatsapp-business-phone-number.json`.
- `npm run conformance` is currently a stub because Meta's official Business SDK is not yet installed and pinned as a development dependency.
