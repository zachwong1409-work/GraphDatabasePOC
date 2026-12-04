// How each typology rule relates to Bank Negara Malaysia's policy document "AML/CFT/CPF and TFS for FIs" (BNM/RH/PD 030-14,
// issued 5 February 2024). Every reference below was read from that document's text. Descriptions are short paraphrases.
// This is a mapping for a reviewer to check, not a claim of compliance: the bank must set its own red flags (para 22.3.1) and
// Appendix 4a is a list of examples only (para 22.3.3).
//   fit 'close':   the example describes what the rule detects.
//   fit 'partial': the rule covers part of the example, or only some of the evidence it mentions.
export const BNM_DOC = { name: 'AML/CFT/CPF and TFS for FIs', ref: 'BNM/RH/PD 030-14', issued: '5 February 2024' };

export const BNM_MAP = {
  structuring: {
    flags: [
      { id: 'A4a-15', fit: 'partial', text: 'Multiple cash deposits kept under the RM25,000 cash threshold, followed by immediate ATM withdrawals elsewhere. The rule checks the deposits, not the withdrawals.' },
      { id: 'A4a-4', fit: 'partial', text: 'Numerous cash deposits whose total is significant.' }
    ],
    note: 'The limit is the cash threshold report trigger: RM25,000 in cash per account per day, deposits and withdrawals added together (para 21.3.1, 21.3.2).'
  },
  cycle: {
    flags: [],
    note: 'No example in Appendix 4a describes money returning to its origin. It falls under on-going due diligence on transactions with no apparent economic purpose (para 14A.13.2(c)). This rule is ours, not a BNM-listed red flag.'
  },
  layering: {
    flags: [
      { id: 'A4a-16', fit: 'close', text: 'Pass-through accounts with high credits and debits and low balances.' },
      { id: 'A4a-29', fit: 'partial', text: 'A large deposit withdrawn within the same or next few days.' }
    ],
    note: ''
  },
  mule: {
    flags: [
      { id: 'A4a-29', fit: 'close', text: 'A large deposit into a newly opened account, withdrawn within days.' },
      { id: 'A4a-28', fit: 'close', text: 'Many individuals paying into the same account without adequate explanation.' },
      { id: 'A4a-38', fit: 'partial', text: 'High volume of small transfers from many counterparties, followed by withdrawals and transfers.' }
    ],
    note: ''
  },
  sanctions: {
    flags: [],
    note: 'Screening against targeted financial sanctions is a separate regime (sections 27 to 29 of the policy document), not an Appendix 4a red flag. Those sections have not been reviewed here. Matching here is on names in a synthetic list only.'
  },
  hidden_ownership: {
    flags: [
      { id: 'A4a-36', fit: 'partial', text: 'Dealings with front, shell or shelf companies.' }
    ],
    note: 'The test follows the beneficial-owner cascade, which starts with natural persons holding more than 25% (para 14A.9.6(a)). This rule multiplies holdings through company layers, which the paragraph does not spell out.'
  },
  id_ring: {
    flags: [
      { id: 'A4a-33', fit: 'partial', text: 'A common mobile number, address or employment reference used by many individuals to open accounts in different names.' }
    ],
    note: 'The rule covers shared phones and devices. Addresses alone are not alerted on, to avoid flagging neighbours and families.'
  }
};
