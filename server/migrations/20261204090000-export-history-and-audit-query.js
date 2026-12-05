"use strict";

/** Preserve existing audit events; only add transactional history and indexes. */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        "export_approval_history",
        {
          id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
          teamId: { type: Sequelize.UUID, allowNull: false },
          approvalId: {
            type: Sequelize.UUID,
            allowNull: false,
            references: { model: "export_approvals", key: "id" },
          },
          actorId: { type: Sequelize.UUID, allowNull: false },
          actorName: { type: Sequelize.STRING, allowNull: false },
          action: { type: Sequelize.STRING, allowNull: false },
          previousStatus: { type: Sequelize.STRING, allowNull: true },
          status: { type: Sequelize.STRING, allowNull: false },
          response: { type: Sequelize.TEXT, allowNull: true },
          fileOperationId: { type: Sequelize.UUID, allowNull: true },
          effectiveAt: { type: Sequelize.DATE, allowNull: false },
          createdAt: { type: Sequelize.DATE, allowNull: false },
          updatedAt: { type: Sequelize.DATE, allowNull: false },
        },
        { transaction }
      );
      await queryInterface.addIndex(
        "export_approval_history",
        ["teamId", "approvalId", "createdAt", "id"],
        { transaction }
      );
      await queryInterface.sequelize.query(
        `CREATE INDEX security_audit_task_idx ON events ("teamId", (data->>'fileOperationId'), "createdAt") WHERE name = 'security.audit'`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `CREATE INDEX security_audit_approval_idx ON events ("teamId", (data->>'approvalId'), "createdAt") WHERE name = 'security.audit'`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `CREATE INDEX security_audit_transfer_idx ON events ("teamId", (data->>'transferId'), "createdAt") WHERE name = 'security.audit'`,
        { transaction }
      );
    });
  },
  async down() {
    throw new Error(
      "Approval history must be retained during application rollback."
    );
  },
};
