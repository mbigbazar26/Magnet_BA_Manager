ALTER TABLE "Contact"
  ADD COLUMN "whatsappReachable" BOOLEAN,
  ADD COLUMN "whatsappReachabilityAt" TIMESTAMP(3);

-- Preserve any custom group that already has the requested name.
INSERT INTO "ContactGroup" ("id", "name", "systemKey", "updatedAt")
SELECT 'system_whatsapp_unreachable', candidate.name, 'WHATSAPP_UNREACHABLE', CURRENT_TIMESTAMP
FROM generate_series(0, (SELECT COUNT(*) FROM "ContactGroup")) AS suffix(n)
CROSS JOIN LATERAL (
  SELECT CASE WHEN suffix.n = 0 THEN 'Not reachable via WhatsApp'
    ELSE 'Not reachable via WhatsApp (automatic ' || suffix.n || ')' END AS name
) AS candidate
WHERE NOT EXISTS (SELECT 1 FROM "ContactGroup" g WHERE g."name" = candidate.name)
ORDER BY suffix.n
LIMIT 1;
