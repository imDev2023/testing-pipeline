// The public API page (#276; docs/spec/pipescope-screens.md, "Public API page"): built from the API's
// own catalog (terminal-api's src/publicReads.ts), so every read it lists is one the API serves,
// grouped as the catalog groups them, each with its parameters, its example request on the hosted
// deployment and the answer recorded there (src/content/apiExamples.ts); then the GET routes left off
// and why. Every word is src/content/api.ts's; it reads nothing with the page, so it costs the API
// and its database nothing to show.
import { Fragment, type ReactNode } from "react";
import { PUBLIC_API } from "terminal-api/config";
import { NOT_ON_THE_PAGE, OFF_PAGE_REASONS, PUBLIC_READS, READ_GROUPS } from "terminal-api/public-reads";
import { API_PAGE_TEXT as TEXT, READ_WORDS } from "@/content/api";
import { API_EXAMPLES } from "@/content/apiExamples";
import { CopyButton } from "../CopyButton";
import page from "../Page.module.css";
import { PageHead } from "../PageHead";
import { StaticPanel } from "../Panel";
import { Table } from "../Table";
import styles from "./ApiPage.module.css";

type PublicRead = (typeof PUBLIC_READS)[number];

/** A route as the page writes it: each value of its path named in braces, `/v1/markets/{market}`. */
export const documentedPath = (route: string) => route.replace(/:([A-Za-z_]+)/g, "{$1}");

/** A path or URL that may break after each slash and nowhere else, so a long one wraps on a phone without splitting a name. */
function Breakable({ text }: { text: string }) {
  const parts = text.split("/");
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}

/** A sentence with its `code` set as code. */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

function List({ lines }: { lines: readonly string[] }) {
  return (
    <ul className={page.list}>
      {lines.map((line) => (
        <li key={line}>
          <Words text={line} />
        </li>
      ))}
    </ul>
  );
}

const CONTENTS = [
  { id: "base-url", label: TEXT.base.heading },
  { id: "read-limits", label: TEXT.limits.heading },
  { id: "paging", label: TEXT.paging.heading },
  { id: "shared-answers", label: TEXT.fresh.heading },
  { id: "canary-fields", label: TEXT.canary.heading },
  { id: "reads", label: TEXT.reads.heading },
  { id: "not-on-this-page", label: TEXT.offPage.heading },
];

/** One read's parameters: the values in its path, then its query parameters, each with what it takes. */
function Parameters({ read }: { read: PublicRead }) {
  const words = READ_WORDS[read.path].params as Record<string, string>;
  const inPath = read.path
    .split("/")
    .filter((part) => part.startsWith(":"))
    .map((part) => part.slice(1));
  const required: readonly string[] = "required" in read ? read.required : [];
  const rows = [...inPath.map((name) => ({ name, where: TEXT.reads.pathValue })), ...read.query.map((name) => ({ name, where: required.includes(name) ? TEXT.reads.queryRequired : TEXT.reads.queryValue }))];
  if (!rows.length) return null;
  return (
    <Table
      caption={`${TEXT.reads.columns.name}s of ${documentedPath(read.path)}`}
      columns={[
        { key: "name", label: TEXT.reads.columns.name },
        { key: "where", label: TEXT.reads.columns.where },
        { key: "what", label: TEXT.reads.columns.what },
      ]}
      rows={rows.map(({ name, where }) => ({
        key: name,
        cells: {
          name: <code>{name}</code>,
          where,
          // One element a cell, so its words stay together beside its label when the table becomes blocks on a phone.
          what: (
            <div>
              <Words text={words[name]!} />
            </div>
          ),
        },
      }))}
    />
  );
}

/** What the example request answered on the hosted deployment: its JSON, trimmed, in a box that scrolls, or what the image was. */
function ExampleAnswer({ read }: { read: PublicRead }) {
  const example = API_EXAMPLES.answers[read.example];
  if (!example) return null;
  if (example.kind === "image")
    return (
      <p className={styles.note} data-example-answer="">
        {TEXT.reads.image(example.contentType, example.bytes)}
      </p>
    );
  return (
    <>
      {/* It scrolls, so it takes the focus for a keyboard to scroll it. */}
      <pre className={styles.answer} tabIndex={0} aria-label={TEXT.reads.scrollLabel(documentedPath(read.path))} data-example-answer="">
        {JSON.stringify(example.body, null, 2)}
      </pre>
      <p className={styles.note}>{TEXT.reads.trimmed(PUBLIC_API.exampleItems)}</p>
    </>
  );
}

function Read({ read }: { read: PublicRead }) {
  const words = READ_WORDS[read.path];
  const id = `read-${read.path.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
  const request = `${PUBLIC_API.url}${read.example}`;
  return (
    <section className={styles.read} aria-labelledby={id} data-route={read.path}>
      <header className={styles.readHead}>
        <h4 id={id} className={styles.route}>
          <span className={styles.method}>GET</span> <code className={styles.path}>
            <Breakable text={documentedPath(read.path)} />
          </code>
        </h4>
        <p>
          <Words text={words.what} />
        </p>
      </header>
      <Parameters read={read} />
      <div className={styles.part}>
        <h5>{TEXT.reads.example}</h5>
        <div className={styles.request}>
          <code className={styles.url} data-example-request="">{request}</code>
          <CopyButton text={request} words={{ copy: TEXT.reads.copy, copied: TEXT.reads.copied, failed: TEXT.reads.copyFailed }} />
        </div>
      </div>
      <div className={styles.part}>
        <h5>{TEXT.reads.answer}</h5>
        <ExampleAnswer read={read} />
      </div>
    </section>
  );
}

function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}

export function ApiPage() {
  const offPage = Object.entries(NOT_ON_THE_PAGE);
  return (
    <article className={page.page}>
      <PageHead title={TEXT.title} lead={TEXT.lead}>
        <ul className={styles.notes}>
          {TEXT.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </PageHead>
      <nav aria-label={TEXT.contentsLabel} className={styles.contents}>
        <ul>
          {CONTENTS.map(({ id, label }) => (
            <li key={id}>
              <a href={`#${id}`}>{label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <div className={styles.intro}>
        <StaticPanel id="base-url" title={TEXT.base.heading}>
          <div className={styles.body}>
            <p>{TEXT.base.before}</p>
            <div className={styles.request}>
              <code className={styles.url}>{PUBLIC_API.url}</code>
              <CopyButton text={PUBLIC_API.url} words={{ copy: TEXT.reads.copy, copied: TEXT.reads.copied, failed: TEXT.reads.copyFailed }} />
            </div>
            <p>
              <Words text={TEXT.base.after} />
            </p>
          </div>
        </StaticPanel>
        <StaticPanel id="read-limits" title={TEXT.limits.heading}>
          <List lines={TEXT.limits.lines} />
        </StaticPanel>
        <StaticPanel id="paging" title={TEXT.paging.heading}>
          <div className={styles.body}>
            <List lines={TEXT.paging.lines} />
            <Table
              caption={TEXT.paging.heading}
              columns={[
                { key: "list", label: TEXT.paging.columns.list },
                { key: "fallback", label: TEXT.paging.columns.fallback },
                { key: "max", label: TEXT.paging.columns.max },
              ]}
              rows={TEXT.paging.rows.map((row) => ({ key: row.list, cells: row }))}
            />
          </div>
        </StaticPanel>
        <StaticPanel id="shared-answers" title={TEXT.fresh.heading}>
          <List lines={TEXT.fresh.lines} />
        </StaticPanel>
      </div>
      <StaticPanel id="canary-fields" title={TEXT.canary.heading}>
            <div className={styles.body}>
              {TEXT.canary.lines.map((line) => (
                <p key={line} className={styles.canaryRule}>
                  {line}
                </p>
              ))}
              <dl className={styles.fields}>
                {TEXT.canary.fields.map(({ field, means }) => (
                  <div key={field}>
                    <dt>
                      {field.split(", ").map((name, i) => (
                        <Fragment key={name}>
                          {i > 0 && ", "}
                          <code>{name}</code>
                        </Fragment>
                      ))}
                    </dt>
                    <dd>
                      <Words text={means} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
      </StaticPanel>

      <Part id="reads" title={TEXT.reads.heading}>
        {READ_GROUPS.map((group) => (
          <section key={group} className={styles.group} aria-labelledby={`reads-${group}`}>
            <h3 id={`reads-${group}`}>{TEXT.reads.groups[group]}</h3>
            {PUBLIC_READS.filter((read) => read.group === group).map((read) => (
              <Read key={read.path} read={read} />
            ))}
          </section>
        ))}
      </Part>

      <Part id="not-on-this-page" title={TEXT.offPage.heading}>
        <p className={styles.lede}>{TEXT.offPage.lead}</p>
        <div className={styles.offPage}>
          {OFF_PAGE_REASONS.map((reason) => (
            <div key={reason} className={styles.reason}>
              <p>{TEXT.offPage.reasons[reason]}</p>
              <ul>
                {offPage
                  .filter(([, why]) => why === reason)
                  .map(([path]) => (
                    <li key={path}>
                      <code>
                        GET <Breakable text={documentedPath(path)} />
                      </code>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        <p className={styles.note}>
          {TEXT.decisions.before}
          {TEXT.decisions.ids.map(({ id, href }, i) => (
            <Fragment key={id}>
              {i === 0 ? "" : i === TEXT.decisions.ids.length - 1 ? " and " : ", "}
              <a href={href} className={styles.decision}>
                {id}
              </a>
            </Fragment>
          ))}
          {TEXT.decisions.after}
        </p>
      </Part>
    </article>
  );
}
