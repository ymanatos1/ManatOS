/** Subsystem-owned canonical Entity/Value Object declarations in presentation order. */
import { sysBOGuardsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-guards.js';
import { sysBOGuardsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-guards.js';
import { sysBOProjectsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-projects.js';
import { sysBOProjectsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-projects.js';
import { sysBOProjectLocationsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-project-locations.js';
import { sysBOProjectLocationsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-project-locations.js';
import { sysBOPostsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-posts.js';
import { sysBOPostsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-posts.js';
import { sysBOGuardSchedulingAvailabilitiesMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-guard-scheduling-availabilities.js';
import { sysBOGuardSchedulingAvailabilitiesUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-guard-scheduling-availabilities.js';
import { sysBOGuardShiftAssignmentsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-guard-shift-assignments.js';
import { sysBOGuardShiftAssignmentsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-guard-shift-assignments.js';
import { sysBOGuardShiftExceptionsMetadata } from '../../../bo/platforms/panoptes/surveillance/bo-guard-shift-exceptions.js';
import { sysBOGuardShiftExceptionsUIMetadata } from '../../../ui/platforms/panoptes/surveillance/ui-guard-shift-exceptions.js';

export const SURVEILLANCE_OBJECTS = [
  {
    kind: 'entity' as const,
    metadata: sysBOProjectsMetadata,
    uiMetadata: sysBOProjectsUIMetadata,
    navigation: {
      id: 'projects',
      text: '@PL.Panoptes.Projects' /* Projects */,
      icon: 'bi-briefcase-fill',
      tooltip: '@PL.Panoptes.ManageProjects' /* Manage surveillance projects */,
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOProjectLocationsMetadata,
    uiMetadata: sysBOProjectLocationsUIMetadata,
    navigation: {
      id: 'project-locations',
      text: '@PL.Panoptes.Navigation.ProjectLocations',
      icon: 'bi-geo-alt-fill',
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOPostsMetadata,
    uiMetadata: sysBOPostsUIMetadata,
    navigation: {
      id: 'posts',
      text: '@PL.Panoptes.Posts' /* Posts */,
      icon: 'bi-pin-map-fill',
      tooltip: '@PL.Panoptes.ManagePosts' /* Manage surveillance posts */,
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOGuardsMetadata,
    uiMetadata: sysBOGuardsUIMetadata,
    navigation: {
      id: 'guards',
      text: '@PL.Panoptes.Guards' /* Guards */,
      icon: 'bi-manatos-guard-fill',
      tooltip: '@PL.Panoptes.ManageGuards' /* Manage guards */,
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOGuardSchedulingAvailabilitiesMetadata,
    uiMetadata: sysBOGuardSchedulingAvailabilitiesUIMetadata,
    navigation: {
      id: 'guard-scheduling-availabilities',
      text: '@PL.Panoptes.Navigation.SchedulingAuthorizations',
      icon: 'bi-shield-check',
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOGuardShiftAssignmentsMetadata,
    uiMetadata: sysBOGuardShiftAssignmentsUIMetadata,
    navigation: {
      id: 'guard-shift-assignments',
      text: '@PL.Panoptes.Navigation.ShiftAssignments',
      icon: 'bi-calendar-week',
    },
  },
  {
    kind: 'entity' as const,
    metadata: sysBOGuardShiftExceptionsMetadata,
    uiMetadata: sysBOGuardShiftExceptionsUIMetadata,
    navigation: {
      id: 'guard-shift-exceptions',
      text: '@PL.Panoptes.Navigation.ShiftExceptions',
      icon: 'bi-exclamation-triangle',
    },
  },
] as const;
