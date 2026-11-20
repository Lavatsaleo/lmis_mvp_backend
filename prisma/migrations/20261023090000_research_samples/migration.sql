-- Research samples: swabs tracked from the site to the laboratory (chain of custody),
-- and the RESEARCHER role for the laboratory team.

-- AlterTable
ALTER TABLE `User` MODIFY `role` ENUM('SUPER_ADMIN', 'COUNTRY_ADMIN', 'WAREHOUSE_OFFICER', 'FACILITY_OFFICER', 'CLINICIAN', 'VIEWER', 'RESEARCHER') NOT NULL DEFAULT 'VIEWER';

-- CreateTable
CREATE TABLE `SampleProgram` (
    `id` VARCHAR(191) NOT NULL,
    `implementationId` VARCHAR(191) NOT NULL,
    `programId` VARCHAR(191) NOT NULL,
    `programName` VARCHAR(191) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `mapping` JSON NOT NULL,
    `pullCursor` DATETIME(3) NULL,
    `lastPullAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SampleProgram_implementationId_key`(`implementationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Sample` (
    `id` VARCHAR(191) NOT NULL,
    `implementationId` VARCHAR(191) NOT NULL,
    `barcode` VARCHAR(191) NOT NULL,
    `swabType` VARCHAR(191) NULL,
    `inDhis2` BOOLEAN NOT NULL DEFAULT false,
    `dhis2EventUid` VARCHAR(191) NULL,
    `trackedEntityUid` VARCHAR(191) NULL,
    `orgUnitUid` VARCHAR(191) NULL,
    `orgUnitName` VARCHAR(191) NULL,
    `studyId` VARCHAR(191) NULL,
    `patientId` VARCHAR(191) NULL,
    `collectedAt` DATETIME(3) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'COLLECTED',
    `consignmentId` VARCHAR(191) NULL,
    `currentLocationId` VARCHAR(191) NULL,
    `receivedAtBaseAt` DATETIME(3) NULL,
    `labCheckedAt` DATETIME(3) NULL,
    `dhis2UpdatedAt` DATETIME(3) NULL,
    `deleted` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Sample_consignmentId_idx`(`consignmentId`),
    INDEX `Sample_status_idx`(`status`),
    INDEX `Sample_orgUnitUid_idx`(`orgUnitUid`),
    INDEX `Sample_studyId_idx`(`studyId`),
    INDEX `Sample_patientId_idx`(`patientId`),
    UNIQUE INDEX `Sample_implementationId_barcode_key`(`implementationId`, `barcode`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SampleConsignment` (
    `id` VARCHAR(191) NOT NULL,
    `implementationId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `originId` VARCHAR(191) NOT NULL,
    `currentLocationId` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PACKING',
    `trackingNumber` VARCHAR(191) NULL,
    `note` VARCHAR(191) NULL,
    `createdById` VARCHAR(191) NULL,
    `sentToJubaAt` DATETIME(3) NULL,
    `receivedAtJubaAt` DATETIME(3) NULL,
    `sentToLabAt` DATETIME(3) NULL,
    `receivedAtLabAt` DATETIME(3) NULL,
    `checkedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SampleConsignment_code_key`(`code`),
    INDEX `SampleConsignment_implementationId_status_idx`(`implementationId`, `status`),
    INDEX `SampleConsignment_originId_idx`(`originId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SampleEvent` (
    `id` VARCHAR(191) NOT NULL,
    `implementationId` VARCHAR(191) NOT NULL,
    `sampleId` VARCHAR(191) NULL,
    `consignmentId` VARCHAR(191) NULL,
    `type` VARCHAR(191) NOT NULL,
    `locationId` VARCHAR(191) NULL,
    `locationName` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `userName` VARCHAR(191) NULL,
    `note` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SampleEvent_sampleId_idx`(`sampleId`),
    INDEX `SampleEvent_consignmentId_idx`(`consignmentId`),
    INDEX `SampleEvent_implementationId_createdAt_idx`(`implementationId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SampleProgram` ADD CONSTRAINT `SampleProgram_implementationId_fkey` FOREIGN KEY (`implementationId`) REFERENCES `Implementation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Sample` ADD CONSTRAINT `Sample_implementationId_fkey` FOREIGN KEY (`implementationId`) REFERENCES `Implementation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Sample` ADD CONSTRAINT `Sample_consignmentId_fkey` FOREIGN KEY (`consignmentId`) REFERENCES `SampleConsignment`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Sample` ADD CONSTRAINT `Sample_currentLocationId_fkey` FOREIGN KEY (`currentLocationId`) REFERENCES `Facility`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SampleConsignment` ADD CONSTRAINT `SampleConsignment_implementationId_fkey` FOREIGN KEY (`implementationId`) REFERENCES `Implementation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SampleConsignment` ADD CONSTRAINT `SampleConsignment_originId_fkey` FOREIGN KEY (`originId`) REFERENCES `Facility`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SampleConsignment` ADD CONSTRAINT `SampleConsignment_currentLocationId_fkey` FOREIGN KEY (`currentLocationId`) REFERENCES `Facility`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SampleEvent` ADD CONSTRAINT `SampleEvent_sampleId_fkey` FOREIGN KEY (`sampleId`) REFERENCES `Sample`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SampleEvent` ADD CONSTRAINT `SampleEvent_consignmentId_fkey` FOREIGN KEY (`consignmentId`) REFERENCES `SampleConsignment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

