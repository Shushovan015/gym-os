import { phpGet, phpPost } from "@src/Client/phpApi";
import { parseLegacyDate } from "./normalizer";
import type { ParsedLegacyData, MigrationResult } from "./types";
import { parseLegacySQLDump, validateParsedData } from "./parser/sqlParser";
import {
  createMigrationContext,
  migrateRegisterRow,
  migrateOfficeRegisterRow,
  migrateBillRow,
  generateImportPreview,
  generateFieldCompletenessReport,
} from "./mapping";
export interface ImportOptions {
  fileName: string;
  sqlContent: string;
  dryRun?: boolean;
}
export async function runLegacyImport(options: ImportOptions): Promise<MigrationResult> {
  return runPhpLegacyImport(options);
}
async function runPhpLegacyImport({ sqlContent, dryRun = false }: ImportOptions): Promise<MigrationResult> {
  const parsed = parseLegacySQLDump(sqlContent);
  const validation = validateParsedData(parsed);
  if (!validation.valid) return createFailedResult(validation.errors, [], 0, 0, 0, 0, 0);
  const context = createMigrationContext([]);
  const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
  const members = parsed.register
    .filter(({ id }) => validId(id))
    .map((source) => ({
      source,
      profile: migrateRegisterRow(source, context),
    }));
  const memberships = parsed.officeregister.filter(({ id }) => validId(id));
  const bills = parsed.bill
    .filter(({ bill_id }) => validId(bill_id))
    .map((source) => ({
      source,
      date: parseLegacyDate(null, source.paiddate).adDate,
    }));
  const payload = await phpPost<{
    members: number;
    payments: number;
    evidence: number;
    skipped: number;
    review: NonNullable<MigrationResult["reviewItems"]>;
  }>("/admin/legacy-import", { members, memberships, bills, dryRun });
  const invalid = parsed.register.length + parsed.officeregister.length + parsed.bill.length - members.length - memberships.length - bills.length;
  return {
    success: true,
    membersImported: dryRun ? 0 : payload.members,
    membershipsImported: 0,
    paymentsImported: dryRun ? 0 : payload.payments,
    warnings: context.warnings,
    errors: [],
    skippedRecords: payload.skipped + invalid,
    preservedInNotesCount: 0,
    evidenceRecorded: dryRun ? 0 : payload.evidence,
    reviewItems: payload.review,
  };
}
function createFailedResult(
  errors: string[],
  warnings: MigrationResult["warnings"],
  membersImported: number,
  membershipsImported: number,
  paymentsImported: number,
  skippedRecords: number,
  preservedInNotesCount: number,
): MigrationResult {
  return {
    success: false,
    membersImported,
    membershipsImported,
    paymentsImported,
    warnings,
    errors,
    skippedRecords,
    preservedInNotesCount,
  };
}
async function fetchExistingMembers(): Promise<
  Array<{
    id: number;
    member_id: string;
    full_name: string;
    phone: string;
    email: string | null;
  }>
> {
  type ExistingMember = ReturnType<typeof createMigrationContext>["existingMembers"][number];
  const all: ExistingMember[] = [];
  const size = 200;
  for (let offset = 0; ; offset += size) {
    const { members } = await phpGet<{
      members: ExistingMember[];
    }>(`/members?limit=${size}&offset=${offset}`);
    all.push(...members);
    if (members.length < size) return all;
  }
}
export async function previewLegacyImport(sqlContent: string): Promise<{
  preview: ReturnType<typeof generateImportPreview>;
  completenessReport: ReturnType<typeof generateFieldCompletenessReport>;
  parsedData: ParsedLegacyData;
}> {
  const parsedData = parseLegacySQLDump(sqlContent);
  const validation = validateParsedData(parsedData);
  if (!validation.valid) {
    throw new Error(`Validation failed: ${validation.errors.join(", ")}`);
  }
  const existingMembers = await fetchExistingMembers();
  const context = createMigrationContext(existingMembers);
  for (const row of parsedData.register) {
    migrateRegisterRow(row, context);
  }
  for (const row of parsedData.officeregister) {
    migrateOfficeRegisterRow(row, context, context.legacyToNewMap.register);
  }
  for (const row of parsedData.bill) {
    migrateBillRow(row, context, context.legacyToNewMap.register);
  }
  const preview = generateImportPreview(parsedData, context);
  const completenessReport = generateFieldCompletenessReport(parsedData);
  return { preview, completenessReport, parsedData };
}
