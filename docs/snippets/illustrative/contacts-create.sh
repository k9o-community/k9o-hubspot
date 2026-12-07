# Illustrative: shows the shape of the call. Replace the placeholders for your project.

# Create a contact.
curl -X POST "<gateway-url>/@<project-slug>/extensions/hubspot/api/contacts" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{
  "email": "<email>"
}'
