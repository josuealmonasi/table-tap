// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const { translate } = vi.hoisted(() => ({ translate: (key: string, values?: Record<string,string>) => values ? `${key} ${Object.values(values).join(" ")}` : key }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => translate }));
vi.mock("@/components/ui/ScanButton.react-component", () => ({ default: (props: {label:string;onClick:()=>void}) => <button onClick={props.onClick}>{props.label}</button> }));
import SaldoRefunds from "../SaldoRefunds.react-component";

let root: Root; let host: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
async function render(): Promise<void> { host=document.createElement("div");document.body.append(host);root=createRoot(host);await act(async()=>root.render(<SaldoRefunds/>)); }
async function click(button: HTMLButtonElement): Promise<void> { await act(async()=>button.click()); }
function button(text: string): HTMLButtonElement { const found=Array.from(document.querySelectorAll("button")).find(item=>item.textContent?.includes(text)); if(!found) throw new Error(`Missing button ${text}`);return found; }
function input(label: string): HTMLInputElement { const found=Array.from(document.querySelectorAll("input")).find(item=>item.getAttribute("aria-label")===label);if(!found)throw new Error(`Missing input ${label}`);return found; }
afterEach(async()=>{if(root)await act(async()=>root.unmount());host?.remove();localStorage.clear();vi.unstubAllGlobals();});

it("uses the real Modal, confirms the amount, persists an unanswered key without the card code, and blocks a double tap",async()=>{
  const calls: Array<{url:string;body:Record<string,unknown>}> = [];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body)) as Record<string,unknown>;calls.push({url,body});
    if(url.endsWith("/read"))return new Response(JSON.stringify({owed:[],owedTruncated:false,account:{status:"active",balance:{available_cents:10000},truncated:false,topups:[{fundingId:"funding-a",createdAt:"2026-01-01",rail:"cash",amountCents:10000,leftCents:7500,refunds:[]}]}}),{status:200});
    return new Response(JSON.stringify({status:"pending"}),{status:200});
  }));
  await render();
  await act(async()=>{const field=input("saldoRefundScreen.code");const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!;setter.call(field,"0123456789AB");field.dispatchEvent(new Event("input",{bubbles:true}));});
  await click(button("saldoRefundScreen.lookup")); await click(button("saldoRefundScreen.refund"));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await click(button("saldoRefundScreen.confirm"));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const confirmButton=button("saldoRefundScreen.confirm");
  await act(async()=>{confirmButton.click();confirmButton.click();});
  expect(calls.filter(call=>call.url.endsWith("/refund"))).toHaveLength(1);
  const saved=JSON.parse(localStorage.getItem("tt-saldo-refund-attempt:v1")!) as {key:string;body:Record<string,unknown>};
  expect(saved.key).toBe(calls.find(call=>call.url.endsWith("/refund"))?.body.key);
  expect(JSON.stringify(saved)).not.toContain("0123456789AB");
  expect(saved.body).toMatchObject({fundingId:"funding-a",amountCents:7500});
  const oldHost=host;await act(async()=>root.unmount());oldHost.remove();
  await render();await click(button("saldoRefundScreen.retrySame"));
  const sends=calls.filter(call=>call.url.endsWith("/refund"));
  expect(sends).toHaveLength(2);expect(sends[1].body).toEqual(sends[0].body);
});

it("shows still-owed money when the card was deleted and keeps Stripe-pending rows actionless",async()=>{
  const requests: Array<{url:string;body:Record<string,unknown>}> = [];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{const body=JSON.parse(String(init.body)) as Record<string,unknown>;requests.push({url,body});return url.endsWith("/settle")
    ? new Response(JSON.stringify({status:"succeeded"}),{status:200}) : new Response(JSON.stringify({owed:[
    {kind:"obligation",id:"owed-1",fundingId:"fund-1",amountCents:2400,status:"pending",actions:[]},
    {kind:"refund",id:"owed-2",fundingId:"fund-2",amountCents:1200,status:"failed",actions:["retry","cash","terminal"]},
  ],owedTruncated:false,account:null}),{status:200});})); await render();
  expect(document.body.textContent).toContain("saldoRefundScreen.stripeUnknown");
  const pending=Array.from(document.querySelectorAll(".tt-bill-row")).find(row=>row.textContent?.includes("saldoRefundScreen.stripeUnknown"));
  expect(pending?.querySelectorAll("button")).toHaveLength(0);
  await click(button("saldoRefundScreen.terminal")); expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await act(async()=>{const field=Array.from(document.querySelectorAll("input")).at(-1)!;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!;setter.call(field,"voucher-42");field.dispatchEvent(new Event("input",{bubbles:true}));});
  await click(button("saldoRefundScreen.confirm"));
  expect(requests.find(request=>request.url.endsWith("/settle"))?.body).toMatchObject({kind:"refund",id:"owed-2",action:"terminal",terminalRef:"voucher-42"});
});
