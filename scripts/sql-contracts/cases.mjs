import { cases as allocationCases } from "./allocations.mjs";
import { feeCases, stampCase } from "./refund-fees.mjs";
import { closeCase, splitCases } from "./bills.mjs";
import { changeCase, journalCases } from "./accounts.mjs";
import { saleCases, auditCases } from "./offline.mjs";
import { dayCase } from "./shifts.mjs";
import { tipSplitCases } from "./tip-split.mjs";
import { waitlistCases } from "./waitlist.mjs";
import { weeklyReportCases } from "./weekly-report.mjs";
import { cases as couponCases } from "./checkout.mjs";
import { loyaltyCase, kitchenCases } from "./orders.mjs";
import { cases as facturaCases } from "./facturas.mjs";
import { loyaltyCredentialCases } from "./loyalty.mjs";
import { cases as pickupCases } from "./pickup.mjs";
import { handoffCases as pickupHandoffCases } from "./pickup-handoff.mjs";
import { readyCases as pickupReadyCases } from "./pickup-ready.mjs";
import { menuComboCases } from "./menu-combos.mjs";
import { saldoStuckCases } from "./saldo-stuck.mjs";
import { saldoLostCardCases } from "./saldo-lost-card.mjs";
import { saldoReportCases } from "./saldo-report.mjs";
import { walletCases } from "./wallet.mjs";
import { saldoLedgerCases } from "./saldo.mjs";
import { saldoControlCases } from "./saldo-controls.mjs";
import { saldoLoadCases } from "./saldo-loads.mjs";
import { saldoSpendCases } from "./saldo-spend.mjs";
import { saldoReturnCases } from "./saldo-returns.mjs";
import { saldoReturnSafetyCases } from "./saldo-returns-safety.mjs";
import { saldoRefundCases } from "./saldo-refunds.mjs";
import { saldoRefundSettleCases } from "./saldo-refunds-settle.mjs";
import { saldoTerminalCases } from "./saldo-terminal.mjs";
import { saldoDisputeCases } from "./saldo-disputes.mjs";
import { saldoDisputeOrderCases } from "./saldo-disputes-order.mjs";
import { saldoDashboardRefundCases } from "./saldo-dashboard-refunds.mjs";

export const cases = [
  ...allocationCases,
  ...feeCases,
  closeCase,
  changeCase,
  ...saleCases,
  stampCase,
  ...splitCases,
  ...journalCases,
  ...auditCases,
  dayCase,
  ...tipSplitCases,
  ...waitlistCases,
  ...weeklyReportCases,
  loyaltyCase,
  ...loyaltyCredentialCases,
  ...couponCases,
  ...kitchenCases,
  ...facturaCases,
  ...pickupCases,
  ...pickupHandoffCases,
  ...pickupReadyCases,
  ...walletCases,
  ...menuComboCases,
  ...saldoLedgerCases,
  ...saldoControlCases,
  ...saldoLoadCases,
  ...saldoSpendCases,
  ...saldoReturnCases,
  ...saldoReturnSafetyCases,
  ...saldoRefundCases,
  ...saldoRefundSettleCases,
  ...saldoTerminalCases,
  ...saldoDisputeCases,
  ...saldoDisputeOrderCases,
  ...saldoDashboardRefundCases,
  ...saldoReportCases,
  ...saldoStuckCases,
  ...saldoLostCardCases,
];
