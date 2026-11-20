-- Roles from the programme feedback (Nov 2026):
--  - PROGRAM_MANAGER, PROGRAM_OFFICER, LOGISTICS_MANAGER, with an area of
--    counties and/or locations (UserArea);
--  - sections a viewer / programme manager / officer may open (User.sections);
--  - Clinician and Facility Officer merged into one role, Facility Staff
--    (FACILITY_OFFICER). CLINICIAN stays in the list for old records only.

-- AlterTable
ALTER TABLE `User` ADD COLUMN `sections` JSON NULL,
    MODIFY `role` ENUM('SUPER_ADMIN', 'COUNTRY_ADMIN', 'WAREHOUSE_OFFICER', 'FACILITY_OFFICER', 'CLINICIAN', 'VIEWER', 'PROGRAM_MANAGER', 'PROGRAM_OFFICER', 'LOGISTICS_MANAGER', 'RESEARCHER') NOT NULL DEFAULT 'VIEWER';

-- Clinicians become Facility Staff
UPDATE `User` SET `role` = 'FACILITY_OFFICER' WHERE `role` = 'CLINICIAN';

-- CreateTable
CREATE TABLE `UserArea` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `countyId` VARCHAR(191) NULL,
    `facilityId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `UserArea_userId_idx`(`userId`),
    INDEX `UserArea_countyId_idx`(`countyId`),
    INDEX `UserArea_facilityId_idx`(`facilityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `UserArea` ADD CONSTRAINT `UserArea_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UserArea` ADD CONSTRAINT `UserArea_countyId_fkey` FOREIGN KEY (`countyId`) REFERENCES `County`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UserArea` ADD CONSTRAINT `UserArea_facilityId_fkey` FOREIGN KEY (`facilityId`) REFERENCES `Facility`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
