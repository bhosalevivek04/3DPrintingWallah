# Workshop printer management

[Documentation index](../README.md)

Open **Admin → 3D Printers** at `/admin/printers`. Super admins and workshop leads can add and edit printers. Slicing technicians can view the fleet. Support and billing roles cannot access it.

| Status | What to record |
| --- | --- |
| Available | The printer is ready for another job. |
| Printing | Enter an internal job name or reference and the estimated time it will be available. |
| Maintenance | Add the reason and, if known, an estimated return time. |
| Offline | The printer is out of service, not yet commissioned, or retired. No estimated time is shown. |

Times are entered and displayed in the browser’s local time zone and stored in UTC. An expired estimate flags the printer for review; it does not mark it available. Update the status once the machine is actually free. Returning a printer to Available clears its active job and ETA. Use Offline to retain a retired printer’s record rather than deleting it.

The page uses the admin session and database; it does not connect to printers, reserve machines, change order statuses, or use R2. Use internal references instead of including customer information in job names or notes. Writes are versioned to prevent overwriting another staff member’s changes, and each save is recorded in the admin audit log. If someone else saved first, cancel the editor, refresh the list and reopen the printer.

## Release

Apply the [additive Prisma migration](../../prisma/migrations/20261214060000_add_workshop_printers/migration.sql) to an isolated database before using the feature. Verify the target with the [staging deployment guide](staging-deployment.md) before applying migrations. Running the focused tests does not require a live database.
