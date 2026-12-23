// The made-up session the tapes were recorded with. Nobody here exists; the
// image links only have the shape of IPFS links.
const CREATOR = "0x70ed7e57c0de000000000000000000000000c0de";
const TRADER = "0x70ed7e57bee5000000000000000000000000bee5";
const cid = (letter) => `Qm${letter.repeat(44)}`;
const METADATA_URI = `ipfs://${cid("a")}`;
const DRAFT = {
  question: "Who will be the next president of the Example Cooperative?",
  pick: "one",
  items: [
    { name: "Alice Ng", details: "Runs the grants programme.", opensForAnswers: "2028-01-02T12:00:00Z" },
    { name: "Bob Ruiz", opensForAnswers: "2028-01-02T12:00:00Z" },
    { name: "Carol Diaz", opensForAnswers: "2028-01-02T12:00:00Z" },
  ],
  itemQuestion: "How many paying members will the Example Cooperative have on 31 December 2027 if {item} is elected president?",
  unit: "members",
  lowest: "0",
  highest: "5000",
  opensForAnswers: "2027-06-30T12:00:00Z",
  title: "Members in 2027, by president",
  description: "What the market expects from each candidate.",
  itemName: "Candidate",
  itemNamePlural: "Candidates",
  heroImage: `ipfs://${cid("b")}`,
  icon: `ipfs://${cid("c")}`,
};
/// What validate --metadata-out writes for DRAFT, written out by hand: the helper has to agree with it.
const DOCUMENT = {
  schemaVersion: 1,
  session: { title: DRAFT.title, description: DRAFT.description, heroImage: `/ipfs/${cid("b")}`, icon: `/ipfs/${cid("c")}`, itemName: "Candidate", itemNamePlural: "Candidates", blocks: [] },
  children: [
    { outcomeIndex: 0, displayName: "Alice Ng", color: "#a351f1", blocks: [{ type: "markdown", body: "Runs the grants programme." }] },
    { outcomeIndex: 1, displayName: "Bob Ruiz", color: "#937a0c", blocks: [] },
    { outcomeIndex: 2, displayName: "Carol Diaz", color: "#0c8996", blocks: [] },
  ],
};
const IPFS = { [`/ipfs/${cid("a")}`]: JSON.stringify(DOCUMENT), [`/ipfs/${cid("b")}`]: "image", [`/ipfs/${cid("c")}`]: "image" };
module.exports = { CREATOR, TRADER, METADATA_URI, DRAFT, DOCUMENT, IPFS };
