/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as alerts from "../alerts.js";
import type * as applications from "../applications.js";
import type * as candidates from "../candidates.js";
import type * as drafts from "../drafts.js";
import type * as jobs from "../jobs.js";
import type * as lib_alertText from "../lib/alertText.js";
import type * as lib_alerting from "../lib/alerting.js";
import type * as lib_application from "../lib/application.js";
import type * as lib_clock from "../lib/clock.js";
import type * as lib_cv from "../lib/cv.js";
import type * as lib_duplicates from "../lib/duplicates.js";
import type * as lib_matching from "../lib/matching.js";
import type * as lib_profiles from "../lib/profiles.js";
import type * as lib_reportTemplate from "../lib/reportTemplate.js";
import type * as lib_schedule from "../lib/schedule.js";
import type * as lib_scoring from "../lib/scoring.js";
import type * as lib_sourceHealth from "../lib/sourceHealth.js";
import type * as lib_sources from "../lib/sources.js";
import type * as lib_tracking from "../lib/tracking.js";
import type * as lib_validators from "../lib/validators.js";
import type * as migrations from "../migrations.js";
import type * as offerMails from "../offerMails.js";
import type * as operations from "../operations.js";
import type * as pipeline from "../pipeline.js";
import type * as settings from "../settings.js";
import type * as sources from "../sources.js";
import type * as tracking from "../tracking.js";
import type * as workflows from "../workflows.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  alerts: typeof alerts;
  applications: typeof applications;
  candidates: typeof candidates;
  drafts: typeof drafts;
  jobs: typeof jobs;
  "lib/alertText": typeof lib_alertText;
  "lib/alerting": typeof lib_alerting;
  "lib/application": typeof lib_application;
  "lib/clock": typeof lib_clock;
  "lib/cv": typeof lib_cv;
  "lib/duplicates": typeof lib_duplicates;
  "lib/matching": typeof lib_matching;
  "lib/profiles": typeof lib_profiles;
  "lib/reportTemplate": typeof lib_reportTemplate;
  "lib/schedule": typeof lib_schedule;
  "lib/scoring": typeof lib_scoring;
  "lib/sourceHealth": typeof lib_sourceHealth;
  "lib/sources": typeof lib_sources;
  "lib/tracking": typeof lib_tracking;
  "lib/validators": typeof lib_validators;
  migrations: typeof migrations;
  offerMails: typeof offerMails;
  operations: typeof operations;
  pipeline: typeof pipeline;
  settings: typeof settings;
  sources: typeof sources;
  tracking: typeof tracking;
  workflows: typeof workflows;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
