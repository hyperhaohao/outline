import type { InferAttributes, InferCreationAttributes } from "sequelize";
import { Column, DataType, Table } from "sequelize-typescript";
import IdModel from "./base/IdModel";

/** Append-only business history committed with the approval transaction. */
@Table({
  tableName: "export_approval_history",
  modelName: "export_approval_history",
})
class ExportApprovalHistory extends IdModel<
  InferAttributes<ExportApprovalHistory>,
  Partial<InferCreationAttributes<ExportApprovalHistory>>
> {
  @Column(DataType.UUID)
  teamId: string;
  @Column(DataType.UUID)
  approvalId: string;
  @Column(DataType.UUID)
  actorId: string;
  @Column(DataType.STRING)
  actorName: string;
  @Column(DataType.STRING)
  action: string;
  @Column(DataType.STRING)
  previousStatus: string | null;
  @Column(DataType.STRING)
  status: string;
  @Column(DataType.TEXT)
  response: string | null;
  @Column(DataType.UUID)
  fileOperationId: string | null;
  @Column(DataType.DATE)
  effectiveAt: Date;
}

export default ExportApprovalHistory;
