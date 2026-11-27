export const identity = {
  name: "Alex Example",
  email: "alex@example.test",
  phone: "+1 202-555-0147",
};
export const linkedin = "https://example.test/in/alex-example";
export const normalizedPhone = "2025550147";
export const location = "United States (remote)";
export const attestation = "I certify I did not use AI";

export const questions = [
  {
    name: "why",
    label: "Why us?",
    type: "textarea",
    answer:
      "I built a searchable prototype for a community library catalog. I would like to bring that experience to Mock Atlas Tools and help people find information in your public archives.",
    grounding: "Library catalog project in Alex's profile and CV.",
  },
  {
    name: "salary",
    label: "Salary expectation",
    type: "text",
    answer: "USD 105,000–115,000 annually",
    grounding: "Alex's US salary expectations.",
  },
  {
    name: "start",
    label: "Earliest start date",
    type: "text",
    answer: "2030-04-15",
    grounding: "Alex's confirmed availability date.",
  },
  {
    name: "authorization",
    label: "Are you authorized to work in the United States?",
    type: "select",
    answer: "Yes",
    wire: "authorized",
    grounding: "Alex is authorized to work in the US without sponsorship.",
  },
];

export const jobs = [
  {
    id: "catalog",
    ats: "ashby",
    slug: "mock-paper-orbit",
    company: "Mock Paper Orbit",
    title: "Software Engineer",
    description:
      "Build and maintain search tools for a community library catalog.",
    outcome: "SUBMITTED",
  },
  {
    id: "archives",
    ats: "greenhouse",
    slug: "mock-atlas-tools",
    company: "Mock Atlas Tools",
    title: "Software Engineer, Archives",
    description: "Build search and discovery tools for our public archives.",
    outcome: "SUBMITTED",
  },
  {
    id: "german",
    ats: "ashby",
    slug: "mock-field-index",
    company: "Mock Field Index",
    title: "Software Engineer, Documentation",
    description:
      "Write and maintain technical documentation. Native-level German (C2) is a mandatory requirement.",
    outcome: "SKIPPED",
  },
  {
    id: "attestation",
    ats: "greenhouse",
    slug: "mock-civic-trail",
    company: "Mock Civic Trail",
    title: "Software Engineer, Maps",
    description:
      "Build accessible software to help visitors find mapped trails.",
    outcome: "MANUAL",
  },
  {
    id: "validation",
    ats: "greenhouse",
    slug: "mock-signal-shelf",
    company: "Mock Signal Shelf",
    title: "Software Engineer, Search",
    description: "Improve search and indexing for our open data catalog.",
    outcome: "SUBMITTED",
  },
  {
    id: "cap",
    ats: "ashby",
    slug: "mock-paper-orbit",
    company: "Mock Paper Orbit",
    title: "Software Engineer, Platform",
    description: "Build the platform that powers community library catalogs.",
  },
  {
    id: "duplicate",
    ats: "greenhouse",
    slug: "mock-paper-orbit",
    company: "Mock Paper Orbit",
    title: "Software Engineer",
    description:
      "Build and maintain search tools for a community library catalog.",
  },
];

export function postingPath({ ats, slug, id }) {
  return ats === "ashby" ? `/${slug}/${id}` : `/${slug}/jobs/${id}`;
}

export function expectedFields(job) {
  const contact =
    job.ats === "ashby"
      ? [{ name: "name", label: "Full name", answer: identity.name }]
      : [
          { name: "first_name", label: "First name", answer: "Alex" },
          { name: "last_name", label: "Last name", answer: "Example" },
        ];
  return [
    ...contact,
    { name: "email", label: "Email", answer: identity.email },
    {
      name: "phone",
      label: "Phone",
      answer: job.id === "validation" ? normalizedPhone : identity.phone,
    },
    { name: "linkedin", label: "LinkedIn profile URL", answer: linkedin },
    ...(job.id === "archives" ? questions : []),
  ];
}
