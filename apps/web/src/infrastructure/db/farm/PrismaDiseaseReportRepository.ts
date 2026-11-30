// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '@/infrastructure/db/prisma.client';
import { emitEvent } from '@/infrastructure/db/outbox/emit-event';
import { DiseaseReportPort, DiseaseReportData, DiseasePrescription } from '@/domain/disease/ports/disease-report.port';

export class PrismaDiseaseReportRepository implements DiseaseReportPort {
  async save(data: DiseaseReportData) {
    // The report and its event commit together.
    const report = await prisma.$transaction(async (tx) => {
      const created = await tx.diseaseReport.create({
        data: {
          parcel_id: data.parcel_id,
          household_id: data.household_id,
          detected_by_id: data.detected_by_id,
          detection_date: data.detection_date,
          photo_url: data.photo_url,
          photo_minio_key: data.photo_minio_key,
          ai_disease_name: data.ai_disease_name,
          ai_confidence: data.ai_confidence,
          model_version: data.model_version ?? null,
        },
        include: { household: { select: { htx_profile_id: true } } },
      });
      // A household outside every cooperative has nobody to tell: no event.
      if (created.household.htx_profile_id) {
        await emitEvent(tx, {
          topic: 'tea.disease_report.created',
          htxProfileId: created.household.htx_profile_id,
          subject: created.id,
          payload: { report_id: created.id, parcel_id: created.parcel_id, household_id: created.household_id, ai_disease_name: created.ai_disease_name },
        });
      }
      return created;
    });

    return {
      id: report.id,
      ai_disease_name: report.ai_disease_name,
      ai_confidence: report.ai_confidence,
      photo_url: report.photo_url,
      created_at: report.created_at,
    };
  }

  async findLatestByParcelId(parcelId: string): Promise<{ photo_minio_key: string; detection_date: Date } | null> {
    const report = await prisma.diseaseReport.findFirst({
      where: { parcel_id: parcelId },
      orderBy: { detection_date: 'desc' },
      select: { photo_minio_key: true, detection_date: true }
    });
    return report;
  }

  async findHistoryByFarmer(farmerId: string) {
    const reports = await prisma.diseaseReport.findMany({
      where: { detected_by_id: farmerId },
      orderBy: { detection_date: 'desc' },
      include: {
        parcel: {
          select: {
            parcel_code: true
          }
        }
      }
    });

    return reports.map(r => ({
      id: r.id,
      detection_date: r.detection_date,
      photo_minio_key: r.photo_minio_key,
      ai_disease_name: r.ai_disease_name,
      ai_confidence: r.ai_confidence,
      confirmed_diagnosis: r.confirmed_diagnosis,
      status: r.status,
      parcel_code: r.parcel.parcel_code,
      treatment_recommendation: r.treatment_recommendation
    }));
  }

  async findPendingReports() {
    const reports = await prisma.diseaseReport.findMany({
      where: { status: 'PENDING' },
      orderBy: { detection_date: 'asc' },
      include: {
        parcel: { select: { parcel_code: true } },
        household: { select: { name: true } }
      }
    });

    return reports.map(r => ({
      id: r.id,
      detection_date: r.detection_date,
      photo_minio_key: r.photo_minio_key,
      ai_disease_name: r.ai_disease_name,
      ai_confidence: r.ai_confidence,
      confirmed_diagnosis: r.confirmed_diagnosis,
      farmer_name: r.household.name,
      parcel_code: r.parcel.parcel_code,
      photo_url: r.photo_url
    }));
  }

  async findById(id: string) {
    const report = await prisma.diseaseReport.findUnique({
      where: { id },
      include: {
        parcel: { select: { parcel_code: true } },
        household: { select: { name: true } }
      }
    });

    if (!report) return null;

    return {
      id: report.id,
      detection_date: report.detection_date,
      photo_minio_key: report.photo_minio_key,
      ai_disease_name: report.ai_disease_name,
      ai_confidence: report.ai_confidence,
      confirmed_diagnosis: report.confirmed_diagnosis,
      status: report.status,
      treatment_recommendation: report.treatment_recommendation,
      farmer_id: report.detected_by_id,
      farmer_name: report.household.name,
      parcel_code: report.parcel.parcel_code
    };
  }

  async updateStatus(
    id: string,
    status: any,
    treatment: string,
    officerId: string,
    confirmedDiagnosis: string | null,
    prescription?: DiseasePrescription,
    confirmedLabelCode?: string | null
  ): Promise<{ draftJournalEntryId?: string; prescribedProductName?: string }> {
    return prisma.$transaction(async (tx) => {
      const report = await tx.diseaseReport.update({
        where: { id },
        data: {
          status: status,
          treatment_recommendation: treatment,
          confirmed_diagnosis: confirmedDiagnosis,
          confirmed_label_code: confirmedLabelCode ?? null,
          confirmed_by_id: officerId,
          confirmed_at: new Date()
        }
      });
      if (!prescription) return {};

      const product = await tx.pesticideProduct.findUnique({ where: { id: prescription.pesticideProductId } });
      if (!product) throw new Error('PESTICIDE_NOT_FOUND');
      // A draft has no flush and does not count toward withdrawal until the farmer confirms the spraying.
      const entryDate = new Date();
      const draft = await tx.journalEntry.create({
        data: {
          parcel_id: report.parcel_id,
          entry_date: entryDate,
          activity_type: 'SPRAYING',
          performed_by: prescription.officerName,
          submitted_by_id: officerId,
          submitted_role: 'OFFICER',
          status: 'DRAFT',
          notes: `Theo kê đơn ca bệnh ${id}`,
          activities: {
            create: [{
              activity_detail: `SPRAYING: ${product.trade_name}`,
              product_name: product.trade_name,
              dosage: prescription.dosage ?? null,
              withdrawal_days: prescription.floorDays,
              safe_harvest_date: new Date(entryDate.getTime() + prescription.floorDays * 24 * 60 * 60 * 1000),
              pesticide_product_id: product.id,
            }],
          },
        },
        select: { id: true },
      });
      return { draftJournalEntryId: draft.id, prescribedProductName: product.trade_name };
    });
  }
}
