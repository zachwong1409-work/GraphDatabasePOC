MERGE (a:Application {id: $id})
ON CREATE SET a.label = $label
MERGE (i:Identity {id: $identity})
ON CREATE SET i.label = $identityLabel
MERGE (a)-[owner:APPLICANT {id: $id + ':identity'}]->(i)
ON CREATE SET owner.knownAt = $knownAt, owner.source = $source
MERGE (d:Dealer {id: $dealer})
ON CREATE SET d.label = $dealerLabel
MERGE (a)-[outlet:AT_DEALER {id: $id + ':dealer'}]->(d)
ON CREATE SET outlet.knownAt = $knownAt, outlet.source = $source
WITH a
UNWIND $contacts AS item
MERGE (c:Contact {id: item.contactId})
ON CREATE SET c.label = item.masked
MERGE (a)-[r:USES_CONTACT {id: item.id}]->(c)
ON CREATE SET r.role = item.role, r.source = item.source,
              r.knownAt = item.knownAt, r.verifiedAt = item.verifiedAt
RETURN count(r) AS contacts
