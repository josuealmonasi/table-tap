import { disputeCases } from "./api-cases/disputes.mjs";
import { loyaltyAttachCases } from "./api-cases/loyalty-attach.mjs";
import { completedReturnCases } from "./api-cases/returns.mjs";
import { splitSlotCases } from "./api-cases/split-slots.mjs";
// ============================================================================
// One case per endpoint: the request that SHOULD work.
//
// `pnpm rls` tests who gets refused and `invariants` that a guard exists.
// Neither tests that a legitimate request does its job, and that is the gap the
// bugs the user found before we did came through.
//
// `expect` is the state considered healthy. Several endpoints depend on Stripe,
// and with no connected account their correct answer is a specific refusal
// (409, 400) — that is working. What is never right is a 500.
// ============================================================================
import { adminOpeningCases, adminOwnerCases } from "./api-cases/admin.mjs";
import { menuCopyCases, productCases, couponValidationCases, menuSettingsCases, promotionCleanupCases } from "./api-cases/menu.mjs";
import { membershipCases } from "./api-cases/membership.mjs";
import { posRefusalCases, posRoleCases, posSaleCases } from "./api-cases/pos.mjs";
import { refundListCases, refundDueCases, orderRefundCases } from "./api-cases/refunds.mjs";
import { dinerCases } from "./api-cases/diner.mjs";
import { loyaltyCases } from "./api-cases/loyalty.mjs";
import { splitsCases } from "./api-cases/splits.mjs";
import { checkoutCardCases, checkoutCounterCases, checkoutPlanCases, billPayCases } from "./api-cases/checkout.mjs";
import { checkoutPickupCases, pickupDeskCases, pickupSettingsCases } from "./api-cases/pickup.mjs";
import { paidPickupCases } from "./api-cases/paid-pickup.mjs";
import { dinerPayLaterCases } from "./api-cases/diner-paylater.mjs";
import { cashCases } from "./api-cases/cash.mjs";
import { ingredientsCases } from "./api-cases/ingredients.mjs";
import { inventoryCases } from "./api-cases/inventory.mjs";
import { notificationsCases } from "./api-cases/notifications.mjs";
import { orderBoardCases, tableOrderCases } from "./api-cases/orders.mjs";
import { paymentCounterCases, billCollectionCases } from "./api-cases/payments.mjs";
import { accountsCases } from "./api-cases/accounts.mjs";
import { printerDeliveryCases, orderPrintCases } from "./api-cases/printing.mjs";
import { staffCases } from "./api-cases/staff.mjs";
import { stockEmailCases } from "./api-cases/stock-email.mjs";
import { digestCases } from "./api-cases/digest.mjs";
import { webhooksCases } from "./api-cases/webhooks.mjs";
import { signupCases } from "./api-cases/signup.mjs";
import { retriesCases } from "./api-cases/retries.mjs";
import { paymentCheckCases } from "./api-cases/payment-check.mjs";
import { recoveryCases } from "./api-cases/recovery.mjs";
import { heldResolveCases } from "./api-cases/held-resolve.mjs";
import { facturasStaffCases } from "./api-cases/facturas-staff.mjs";
import { facturasCases } from "./api-cases/facturas.mjs";
import { walletCases } from "./api-cases/wallet.mjs";
import { saldoLoadCases } from "./api-cases/saldo-loads.mjs";
import { saldoSpendCases } from "./api-cases/saldo-spend.mjs";
import { saldoRefundCases } from "./api-cases/saldo-refunds.mjs";
import { saldoSettingsCases } from "./api-cases/saldo-settings.mjs";
import { waitlistCases } from "./api-cases/waitlist.mjs";
import { saldoLostCardCases } from "./api-cases/saldo-lost-card.mjs";

export function cases(fx) {
  return [
    ...recoveryCases(fx),
    ...disputeCases(fx),
    ...heldResolveCases(fx),
    ...facturasCases(),
    ...facturasStaffCases(),
    ...adminOpeningCases(fx),
    ...menuCopyCases(fx),
    ...membershipCases(fx),
    ...productCases(fx),
    ...posRefusalCases(fx),
    ...refundListCases(fx),
    ...dinerCases(fx),
    ...couponValidationCases(fx),
    ...loyaltyCases(fx),
    ...loyaltyAttachCases(),
    ...splitsCases(fx),
    ...splitSlotCases(fx),
    ...checkoutCardCases(fx),
    ...cashCases(fx),
    ...ingredientsCases(fx),
    ...inventoryCases(fx),
    ...refundDueCases(fx),
    ...checkoutCounterCases(fx),
    ...dinerPayLaterCases(fx),
    ...notificationsCases(fx),
    ...orderBoardCases(fx),
    ...paymentCounterCases(fx),
    ...posRoleCases(fx),
    ...accountsCases(fx),
    ...checkoutPlanCases(fx),
    ...checkoutPickupCases(fx),
    ...paidPickupCases(fx),
    ...pickupSettingsCases(fx),
    ...pickupDeskCases(),
    ...posSaleCases(fx),
    ...printerDeliveryCases(fx),
    ...tableOrderCases(fx),
    ...orderPrintCases(fx),
    ...menuSettingsCases(fx),
    ...billCollectionCases(fx),
    ...orderRefundCases(fx),
    ...completedReturnCases(fx),
    ...billPayCases(fx),
    ...promotionCleanupCases(fx),
    ...staffCases(fx),
    ...digestCases(),
    ...stockEmailCases(),
    ...webhooksCases(fx),
    ...adminOwnerCases(fx),
    ...signupCases(fx),
    ...retriesCases(fx),
    ...paymentCheckCases(fx),
    ...walletCases(),
    ...saldoLoadCases(fx),
    ...saldoSpendCases(fx),
    ...saldoRefundCases(),
    ...saldoSettingsCases(),
    ...saldoLostCardCases(),
    ...waitlistCases(fx),
  ];
}
