CALL {
  MATCH p = (a:Application {id: $id})-[:APPLICANT]->(:Identity)
  RETURN 'context' AS kind, p
  UNION ALL
  MATCH p = (a:Application {id: $id})-[:AT_DEALER]->(:Dealer)
  RETURN 'context' AS kind, p
  UNION ALL
  MATCH p = (a:Application {id: $id})-[:USES_CONTACT]->(:Contact)
  RETURN 'context' AS kind, p
  UNION ALL
  MATCH p = (a:Application {id: $id})-[office:USES_CONTACT]->(:Contact)
            <-[shared:USES_CONTACT]-(prior:Application)
  WHERE office.role = 'dealer_office' AND shared.role = 'dealer_office'
    AND prior <> a AND shared.knownAt < office.knownAt
  RETURN 'dealer_context' AS kind, p
  UNION ALL
  MATCH p = (currentIdentity:Identity)<-[:APPLICANT]-(a:Application {id: $id})
            -[own:USES_CONTACT]->(:Contact)<-[other:USES_CONTACT]-(prior:Application)
            -[:APPLICANT]->(previous:Identity)
  WHERE currentIdentity <> previous AND other.knownAt < own.knownAt
    AND own.role = 'applicant_mobile' AND other.role = 'applicant_mobile'
    AND own.verifiedAt <= $asOf AND other.verifiedAt <= $asOf
  RETURN 'direct_match' AS kind, p
  UNION ALL
  MATCH p = (a:Application {id: $id})-[own:USES_CONTACT]->(mobile:Contact)
            <-[other:USES_CONTACT]-(prior:Application)
            -[second:USES_CONTACT]->(extra:Contact)<-[caseLink:CASE_CONTACT]-(fraud:FraudCase)
  MATCH (a)-[currentOwner:APPLICANT]->(currentIdentity:Identity),
        (prior)-[priorOwner:APPLICANT]->(previous:Identity)
  WHERE currentIdentity <> previous AND mobile <> extra AND other.knownAt < own.knownAt
    AND own.role = 'applicant_mobile' AND other.role = 'applicant_mobile'
    AND own.verifiedAt <= $asOf AND other.verifiedAt <= $asOf
    AND second.role IN ['applicant_mobile', 'referee']
    AND currentOwner.knownAt <= $asOf AND priorOwner.knownAt <= $asOf
    AND fraud.confirmedAt <= $asOf
  RETURN 'confirmed_chain' AS kind, p
}
WITH kind, p
WHERE all(r IN relationships(p) WHERE r.knownAt <= $asOf)
RETURN kind,
  [n IN nodes(p) | {
    id: n.id, type: head(labels(n)), label: n.label,
    confirmedAt: n.confirmedAt, confirmationSource: n.confirmationSource
  }] AS nodes,
  [r IN relationships(p) | {
    id: r.id, from: startNode(r).id, to: endNode(r).id, type: type(r),
    role: r.role, knownAt: r.knownAt, source: r.source,
    verifiedAt: CASE WHEN r.verifiedAt <= $asOf THEN r.verifiedAt ELSE null END
  }] AS edges
LIMIT 201
