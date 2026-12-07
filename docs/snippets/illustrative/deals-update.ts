// Illustrative: shows the shape of the call. Replace the placeholders for your project.
// Update a deal.

import { createClient } from "@k9o/core";

const k9o = createClient({
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const hubspot = k9o.extensions.get("hubspot");

try {
  const result = await hubspot.deals.update({
    dealId: "<deal-id>",
    body: {
      "dealstage": "<dealstage>",
      "amount": 0
    },
  });
  console.log(result);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
