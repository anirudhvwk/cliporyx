import type { ApprovalStatus, ClipRequestStatus } from "@open-stream-clipper/contracts";

const STATUS_META: Record<ClipRequestStatus, { label: string; cls: string }> = {
  NEW_REQUEST: { label: "New Request", cls: "badge-info" },
  QUEUED: { label: "Queued", cls: "badge-neutral" },
  PROCESSING: { label: "Processing", cls: "badge-warning" },
  READY_FOR_REVIEW: { label: "Ready for Review", cls: "badge-accent" },
  APPROVED: { label: "Approved", cls: "badge-success" },
  DELIVERED: { label: "Delivered", cls: "badge-success" },
};

const APPROVAL_META: Record<ApprovalStatus, { label: string; cls: string }> = {
  PENDING: { label: "Pending Review", cls: "badge-neutral" },
  CHANGES_REQUESTED: { label: "Changes Requested", cls: "badge-danger" },
  APPROVED: { label: "Approved", cls: "badge-success" },
  REJECTED: { label: "Rejected", cls: "badge-danger" },
};

export function RequestStatusBadge({ status }: { status: ClipRequestStatus }) {
  const meta = STATUS_META[status] ?? { label: status, cls: "badge-neutral" };
  return <span className={`badge ${meta.cls}`}>{meta.label}</span>;
}

export function ApprovalStatusBadge({ status }: { status: ApprovalStatus }) {
  const meta = APPROVAL_META[status] ?? { label: status, cls: "badge-neutral" };
  return <span className={`badge ${meta.cls}`}>{meta.label}</span>;
}
