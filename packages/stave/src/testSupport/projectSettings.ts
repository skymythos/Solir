import { CoordinationSettingsResponseSchema, create, toBinary } from "@solir/protocol";

const concurrency = 6;

export function projectSettings(
  projectId: string,
  revision: string,
  inheritedManual = false,
  manual?: boolean
) {
  const values = { suggestions: 4, starts: 2, concurrency, waves: 5, repairs: 2 };
  return toBinary(
    CoordinationSettingsResponseSchema,
    create(CoordinationSettingsResponseSchema, {
      projectId,
      revision,
      inheritedManual,
      manual,
      inherited: values,
      effective: values,
      ceiling: values,
    })
  );
}
