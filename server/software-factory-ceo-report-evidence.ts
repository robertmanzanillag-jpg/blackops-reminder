import { createHash } from "node:crypto";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export interface FactoryCeoReportEvidenceMaterial {
  orderId: string;
  jobId: string;
  orderRevision: string;
  responseSha256: string;
  receiptSha256: string;
}

export function factoryCeoReportOrderRevision(orderId: string, createdAt: string, text: string): string {
  return sha256(JSON.stringify([orderId, createdAt, text]));
}

export function factoryCeoReportResponseSha256(text: string): string {
  return sha256(text);
}

export function factoryCeoReportReceiptSha256(receipt: unknown): string {
  return sha256(JSON.stringify(receipt));
}

export function factoryCeoReportSettlementEvidenceId(jobId: string, requestSha256: string): string {
  return `ceo-report:${jobId}:${requestSha256}`;
}

export function factoryCeoReportOrderEvidenceRef(material: FactoryCeoReportEvidenceMaterial): string {
  const digest = sha256(JSON.stringify([
    "factory-ceo-report-v1",
    material.orderId,
    material.jobId,
    material.orderRevision,
    material.responseSha256,
    material.receiptSha256,
  ]));
  return `factory_report:${material.jobId}:${digest}`;
}
