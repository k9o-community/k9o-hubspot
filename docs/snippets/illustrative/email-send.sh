# Illustrative: shows the shape of the call. Replace the placeholders for your project.

# Send a single email.
curl -X POST "<gateway-url>/@<project-slug>/extensions/hubspot/api/email/send" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{
  "email_id": 1,
  "to": "<to>"
}'
