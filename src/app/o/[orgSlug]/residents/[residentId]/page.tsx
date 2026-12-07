import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { InviteResident } from "@/components/residents/invite-resident";
import { DocumentsPanel } from "@/components/residents/documents-panel";
import { ResidentForm } from "@/components/residents/resident-form";
import { Badge } from "@/components/ui/badge";
import { formatInstant } from "@/lib/dates";
import { ONBOARDING_LABELS, RESIDENT_STATUS_LABELS, VERIFICATION_LABELS } from "@/lib/residents";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { listDocuments } from "@/server/residents";
import { getResident } from "@/server/residents";
import { uploadLimitBytes } from "@/server/residents";
import { orNotFound } from "../../properties/page-guard";
import {
  confirmUploadAction,
  inviteResidentAction,
  requestUploadAction,
  setVerificationStatusAction,
  updateResidentAction,
} from "../actions";

async function load(orgSlug: string, residentId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "resident.view")) notFound();
  const resident = await orNotFound(getResident(ctx, { residentId }));
  return { ctx, resident };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/residents/[residentId]">): Promise<Metadata> {
  const { orgSlug, residentId } = await params;
  const { resident } = await load(orgSlug, residentId);
  return { title: resident.fullName };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** A resident: profile (editable with `resident.manage`) and the timeline of what happened. */
export default async function ResidentPage({
  params,
}: PageProps<"/o/[orgSlug]/residents/[residentId]">) {
  const { orgSlug, residentId } = await params;
  const { ctx, resident } = await load(orgSlug, residentId);
  const canManage = roleAllows(ctx.role, "resident.manage");
  const { properties } = await listProperties(ctx);
  const documents = await orNotFound(listDocuments(ctx, { residentId }));

  return (
    <div className="max-w-3xl">
      <Link href={`/o/${ctx.orgSlug}/residents`} className={LINK_CLASS}>
        ← Residents
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">{resident.fullName}</h1>
        <Badge variant="secondary">{RESIDENT_STATUS_LABELS[resident.status]}</Badge>
        <Badge variant="outline">{ONBOARDING_LABELS[resident.onboardingStatus]}</Badge>
        <Badge variant={resident.verificationStatus === "rejected" ? "destructive" : "outline"}>
          {VERIFICATION_LABELS[resident.verificationStatus]}
        </Badge>
      </div>
      {resident.verificationStatus === "rejected" && resident.verificationReason ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Rejected: {resident.verificationReason}
        </p>
      ) : null}

      {canManage ? (
        <section aria-labelledby="portal" className="mt-8">
          <h2 id="portal" className="font-heading text-xl font-semibold">
            Resident portal
          </h2>
          <div className="mt-3">
            <InviteResident
              orgSlug={ctx.orgSlug}
              residentId={resident.id}
              hasEmail={resident.email !== null}
              hasAccount={resident.hasAccount}
              invited={resident.onboardingStatus !== "not_invited"}
              invite={inviteResidentAction}
            />
          </div>
        </section>
      ) : null}

      <section aria-labelledby="profile" className="mt-8">
        <h2 id="profile" className="sr-only">
          Profile
        </h2>
        <ResidentForm
          orgSlug={ctx.orgSlug}
          residentId={resident.id}
          readOnly={!canManage}
          idLast4={resident.idDocLast4}
          properties={properties.map((p) => ({ id: p.id, name: p.name }))}
          initial={{
            fullName: resident.fullName,
            phone: resident.phone,
            email: resident.email ?? "",
            emergencyName: resident.emergencyName ?? "",
            emergencyPhone: resident.emergencyPhone ?? "",
            emergencyRelation: resident.emergencyRelation ?? "",
            idDocType: resident.idDocType,
            idNumber: "",
            preferredPropertyId: resident.preferredPropertyId ?? "",
            notes: resident.notes ?? "",
          }}
          submit={updateResidentAction}
        />
      </section>

      <DocumentsPanel
        orgSlug={ctx.orgSlug}
        residentId={resident.id}
        documents={documents.map((doc) => ({
          ...doc,
          uploadedAt: doc.uploadedAt?.toISOString() ?? null,
        }))}
        verification={{ status: resident.verificationStatus, reason: resident.verificationReason }}
        canUpload={canManage}
        canVerify={roleAllows(ctx.role, "resident.verify")}
        maxBytes={uploadLimitBytes()}
        actions={{
          request: requestUploadAction,
          confirm: confirmUploadAction,
          verify: setVerificationStatusAction,
        }}
      />

      <section aria-labelledby="timeline" className="mt-12">
        <h2 id="timeline" className="font-heading text-xl font-semibold">
          Timeline
        </h2>
        <ol className="mt-4 flex flex-col gap-3">
          {resident.timeline.map((entry) => (
            <li key={entry.id} className="rounded-lg border bg-card p-4 text-sm">
              <p className="font-medium">{entry.label}</p>
              <p className="text-muted-foreground">
                {formatInstant(entry.at)} · {entry.actorName ?? "System"}
                {entry.actorRole ? ` (${entry.actorRole})` : ""}
              </p>
              {entry.reason ? <p className="mt-1">Reason: {entry.reason}</p> : null}
              {entry.action === "resident.updated" && entry.changed.length > 0 ? (
                <p className="mt-1 text-muted-foreground">Changed: {entry.changed.join(", ")}</p>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
