MERGE (f:FraudCase {id: $id})
ON CREATE SET f.label = $label, f.confirmedAt = $confirmedAt,
              f.confirmationSource = $confirmationSource
MERGE (c:Contact {id: $contactId})
ON CREATE SET c.label = $masked
MERGE (f)-[r:CASE_CONTACT {id: $id + ':contact'}]->(c)
ON CREATE SET r.role = 'case_identifier', r.knownAt = $knownAt, r.source = $source
RETURN f.id AS id
