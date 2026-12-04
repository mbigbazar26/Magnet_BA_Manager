"use client";
import { useEffect, useState } from "react";
import type { SendReport } from "../lib/send-reports";

const errorLabels: Record<string, string> = {
  "131049": "Marketing delivery limit",
  "131026": "Undeliverable",
  "130472": "Recipient included in a Meta experiment",
};

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function ReportDetails({ report }: { report: SendReport }) {
  const stats = [
    { label: "Eligible recipients", count: report.eligible },
    { label: "Delivered", count: report.delivered },
    { label: "Read (of delivered)", count: report.read },
    { label: "Awaiting delivery", count: report.awaiting },
    { label: "Failed", count: report.failed },
    { label: "Unconfirmed", count: report.unconfirmed },
    { label: report.finishedAt ? "Not submitted" : "No submission recorded", count: report.unsubmitted },
    { label: "Skipped", count: report.skipped },
  ];
  return <>
    <small>{report.recipient} · {report.template} ({report.language}) · {dateTime.format(new Date(report.createdAt))}</small>
    <dl className="delivery-counts">
      {stats.map(({ label, count }) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
    </dl>
    {report.failures.length > 0 && <>
      <strong>Failures by Meta error code</strong>
      <ul className="delivery-failures">
        {report.failures.map(({ code, count }) => <li key={code ?? "missing"}>
          <span>{code ? <><code>{code}</code> · {errorLabels[code] ?? "Other Meta error"}</> : "No error code provided"}</span>
          <strong>{count}</strong>
        </li>)}
      </ul>
    </>}
  </>;
}

export function SendReports({ sendId, submitting, openMessages }: {
  sendId?: string;
  submitting?: boolean;
  openMessages?: () => void;
}) {
  const [reports, setReports] = useState<SendReport[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const url = "/api/desk/send-reports" + (sendId ? "?id=" + encodeURIComponent(sendId) : "");
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch(url, { cache: "no-store", signal: controller.signal });
          if (response.status === 401 || response.redirected) {
            window.location.assign("/login");
            return;
          }
          if (!response.ok) throw new Error("Could not load the delivery report.");
          const data: SendReport[] = await response.json();
          if (!controller.signal.aborted) {
            setReports(data);
            setError(false);
          }
        } catch {
          if (!controller.signal.aborted) setError(true);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sendId]);

  const report = reports?.find(entry => entry.id === selectedId) ?? reports?.[0];
  return <section className={sendId ? "delivery-report send-activity" : "delivery-report panel padded"}>
    <div className="send-activity-head">
      {sendId ? <h3>Delivery report</h3> : <h2>Delivery reports</h2>}
      {openMessages && <button type="button" className="link" onClick={openMessages}>Open Messages →</button>}
    </div>
    {error && <small role="status">Couldn’t refresh the delivery report. Retrying.</small>}
    {!error && !report && <small role="status">{submitting || reports === null ? "Waiting for the send to be recorded…" : sendId ? "No report was recorded for this send." : "Reports appear here for new sends from Messaging Desk."}</small>}
    {!sendId && report && <label>Recent sends<select value={report.id} onChange={event => setSelectedId(event.target.value)}>
      {reports?.map(entry => <option key={entry.id} value={entry.id}>
        {dateTime.format(new Date(entry.createdAt))} · {entry.recipient} · {entry.template}
      </option>)}
    </select></label>}
    {report && <ReportDetails report={report} />}
  </section>;
}
