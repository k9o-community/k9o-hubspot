# Illustrative: shows the shape of the call. Replace the placeholders for your project.

# Update a deal.
curl -X POST "<gateway-url>/@<project-slug>/extensions/hubspot/api/deals/<deal-id>/update" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{
  "dealstage": "<dealstage>",
  "amount": 0
}'
