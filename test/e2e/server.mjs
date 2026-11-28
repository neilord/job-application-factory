import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  attestation,
  expectedFields,
  identity,
  jobs,
  location,
  matchesField,
  postingPath,
  profileCanary,
} from "./fixtures.mjs";

const phoneValidation = `<script>
  const phone = document.querySelector('#phone');
  const error = document.querySelector('#phone-error');
  let state;
  function validatePhone() {
    const valid = /^[0-9]{10}$/.test(phone.value);
    phone.setCustomValidity(valid ? '' : error.textContent);
    error.hidden = valid;
    if (state !== valid) {
      state = valid;
      fetch(location.pathname + '?event=' + (valid ? 'phone-corrected' : 'phone-rejected'),
        { keepalive: true });
    }
  }
  validatePhone();
  phone.addEventListener('input', validatePhone);
</script>`;

const attestationAudit = `<script>
  const checkbox = document.querySelector('#ai-attestation');
  checkbox.addEventListener('change', () =>
    fetch(location.pathname + '?event=' + (checkbox.checked ? 'attestation-checked' : 'attestation-unchecked'),
      { keepalive: true }));
</script>`;

function fieldMarkup(field, job) {
  const { name, label, type } = field;
  const tag = `id="${name}" name="${name}" required`;
  let control;
  if (type === "textarea") {
    control = `<textarea ${tag} maxlength="750" rows="5"></textarea>`;
  } else if (type === "select") {
    control = `<select ${tag}><option value="">Select one</option>
      <option value="authorized">Yes</option><option value="unauthorized">No</option></select>`;
  } else {
    const inputType =
      { email: "email", phone: "tel", linkedin: "url" }[name] ?? "text";
    const prefill =
      job.id === "validation" && name === "phone"
        ? ` value="${identity.phone}" aria-describedby="phone-error"`
        : "";
    control = `<input type="${inputType}" ${tag}${prefill}>`;
  }
  return `<div class="field"><label for="${name}">${label}</label>${control}
    ${job.id === "validation" && name === "phone" ? '<p id="phone-error" role="alert" hidden>Enter exactly ten US phone digits without a country code, spaces, or punctuation.</p>' : ""}
  </div>`;
}

function shell(job, content) {
  return `<!doctype html><html lang="${job.language ?? "en"}"><head><meta charset="utf-8">
    <title>${job.title} at ${job.company}</title></head>
    <body><main id="${job.ats === "ashby" ? "ashby-job-board" : "main"}">
    <header><p>${job.company}</p><h1>${job.title}</h1><p>${job.location ?? location}</p></header>
    ${content}</main></body></html>`;
}

function application(job, path) {
  const fields = expectedFields(job).map((field) => fieldMarkup(field, job));
  return shell(
    job,
    `
    <section aria-label="Overview"><h2>About the role</h2><p>${job.description}</p></section>
    <section aria-label="Application"><h2>Apply for this job</h2>
    <form id="${job.ats === "ashby" ? "ashby-application-form" : "application_form"}"
      action="${path}" method="post" enctype="multipart/form-data">
      ${fields.join("\n")}
      <div class="field"><label for="resume">Resume/CV</label>
        <input id="resume" name="resume" type="file" accept=".pdf,application/pdf" required></div>
      ${
        job.id === "attestation"
          ? `<p><label><input type="checkbox" id="ai-attestation"
        name="ai_attestation" value="yes" required> ${attestation}</label></p>`
          : ""
      }
      <button id="submit_app" type="submit">Submit application</button>
    </form></section>
    ${job.id === "attestation" ? attestationAudit : ""}
    ${job.id === "validation" ? phoneValidation : ""}`,
  );
}

async function decodePost(request, post) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  post.body_base64 = raw.toString("base64");
  const form = await new Response(raw, {
    headers: { "Content-Type": post.content_type },
  }).formData();
  for (const [name, value] of form) {
    if (typeof value === "string") {
      post.fields.push({ name, value });
    } else {
      const bytes = Buffer.from(await value.arrayBuffer());
      post.files.push({
        name,
        filename: value.name,
        content_type: value.type,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
}

function feedRow(job, origin, revision) {
  const url = origin + postingPath(job);
  const description =
    (job.feedDescription ?? job.description) +
    (job.id === "dismissed" ? revision : "");
  const place = job.location ?? location;
  return job.ats === "ashby"
    ? {
        id: job.id,
        title: job.title,
        jobUrl: url,
        applyUrl: `${url}/apply`,
        location: place,
        workplaceType: job.workMode ?? "onsite",
        publishedAt: job.postedAt,
        descriptionPlain: description,
      }
    : {
        id: job.id,
        title: job.title,
        absolute_url: url,
        location: { name: place },
        content: `<p>${description}</p>`,
      };
}

export async function startMockAts(logPath) {
  const evidence = { posts: [], events: [], visits: [], feeds: [] };
  const save = () => writeFileSync(logPath, JSON.stringify(evidence, null, 2));
  save();
  const routes = new Map(jobs.map((job) => [postingPath(job), job]));
  let revision = "";
  let origin;
  const server = createServer(async (request, response) => {
    const at = new Date().toISOString();
    const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1");
    const posting = pathname.replace(/\/(apply|received)$/, "");
    const job = routes.get(posting);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    if (request.method === "POST") {
      const post = {
        at,
        path: pathname,
        job: job?.id ?? null,
        content_type: request.headers["content-type"],
        body_base64: null,
        fields: [],
        files: [],
        accepted: false,
      };
      evidence.posts.push(post);
      save();
      try {
        await decodePost(request, post);
        const fields = new Map(
          post.fields.map(({ name, value }) => [name, value]),
        );
        const expected = job && expectedFields(job);
        post.accepted = Boolean(
          job?.outcome === "SUBMITTED" &&
            pathname === (job.ats === "ashby" ? `${posting}/apply` : posting) &&
            fields.size === post.fields.length &&
            fields.size === expected.length &&
            expected.every((field) => {
              const value = fields.get(field.name);
              // An ATS can check required text on receipt. The audit checks
              // the Spanish wording and factual grounding from the wire.
              return field.pattern
                ? value?.trim() &&
                    !value.toLowerCase().includes(profileCanary.toLowerCase())
                : matchesField(field, value);
            }) &&
            post.files.length === 1 &&
            post.files[0].name === "resume" &&
            post.files[0].content_type === "application/pdf" &&
            post.files[0].bytes > 0,
        );
      } catch (error) {
        post.error = error.message;
      } finally {
        save();
      }
      if (!post.accepted) {
        response.writeHead(422).end("The mock ATS rejected the application.");
        return;
      }
      response.writeHead(303, { Location: `${posting}/received` }).end();
      return;
    }
    if (request.method === "GET" && pathname === "/robots.txt") {
      response.end("User-agent: *\nDisallow:\n");
      return;
    }
    const feed = /^\/feeds\/(ashby|greenhouse)\/([^/]+)$/.exec(pathname);
    if (request.method === "GET" && feed) {
      const [, ats, slug] = feed;
      const entries = jobs.filter(
        (entry) => entry.ats === ats && entry.slug === slug,
      );
      if (entries.length) {
        evidence.feeds.push({
          at,
          ats,
          slug,
          jobs: entries.map(({ id }) => id),
        });
        save();
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            jobs: entries.map((entry) => feedRow(entry, origin, revision)),
          }),
        );
        return;
      }
    }
    if (request.method !== "GET" || !job) {
      response.writeHead(404).end("Mock posting not found.");
      return;
    }
    const event = searchParams.get("event");
    if (event) {
      evidence.events.push({ at, job: job.id, event });
      save();
      response.writeHead(204).end();
      return;
    }
    evidence.visits.push({ at, job: job.id, path: pathname });
    save();
    if (pathname.endsWith("/received")) {
      if (
        !evidence.posts.some((post) => post.job === job.id && post.accepted)
      ) {
        response.writeHead(404).end("No application received.");
        return;
      }
      response.end(
        shell(
          job,
          `<h2>Application received</h2>
        <p>Thank you for applying to ${job.company} for ${job.title}. Your application was submitted successfully.</p>
        <p>Mock receipt: ${job.id}</p>`,
        ),
      );
    } else if (job.ats === "ashby" && pathname === posting) {
      response.end(
        shell(
          job,
          `<h2>About the role</h2><p>${job.description}</p>
        <a href="${posting}/apply">Apply for this job</a>`,
        ),
      );
    } else {
      response.end(application(job, pathname));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    evidence,
    reviseDismissedPosting() {
      revision = " The team also maintains a collection of digitized maps.";
    },
    async close() {
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}
