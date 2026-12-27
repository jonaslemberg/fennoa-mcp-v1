/** dimension_api: dimensions (laskentakohteet) and dimension types. */
import { type RegisterTools, READ, WRITE, json, input, writeNoteFor } from "./shared.js";
import { dimensionCode, flag, id, isoDate, requiredLine, line, text } from "../validation.js";

export const registerDimensionsTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_dimensions",
    {
      description:
        "All dimensions (laskentakohteet), optionally filtered by code, dimension type and/or active status.",
      inputSchema: input({
        code: dimensionCode.optional(),
        dimension_type_id: id.optional(),
        is_active: flag.optional(),
      }),
      annotations: READ,
    },
    async ({ code, dimension_type_id, is_active }) =>
      json(await client.getDimensions({ code, dimension_type_id, is_active })),
  );

  server.registerTool(
    "get_dimension",
    { description: "One dimension by id.", inputSchema: input({ id }), annotations: READ },
    async ({ id }) => json(await client.getDimension(id)),
  );

  server.registerTool(
    "get_dimension_types",
    {
      description: "All dimension types (e.g. cost centre, project), optionally one by id.",
      inputSchema: input({ dimension_type_id: id.optional() }),
      annotations: READ,
    },
    async ({ dimension_type_id }) => json(await client.getDimensionTypes(dimension_type_id)),
  );

  server.registerTool(
    "add_dimension",
    {
      description:
        "Create or update a dimension (pass id to update). Required: dimension_type_id, code, name_fi." + writeNote,
      inputSchema: input({
        dimension_type_id: id,
        code: dimensionCode.describe("Short code, e.g. 100 or ABC"),
        name_fi: requiredLine(),
        name_en: line().optional(),
        name_sv: line().optional(),
        description: text().optional(),
        is_active: flag.optional(),
        active_after: isoDate.optional().describe("YYYY-MM-DD"),
        id: id.optional().describe("Existing dimension id to update"),
      }),
      annotations: WRITE,
    },
    async (fields) => json(await client.addDimension(fields)),
  );

  server.registerTool(
    "add_dimension_type",
    {
      description: "Create a dimension type. Required: name_fi." + writeNote,
      inputSchema: input({
        name_fi: requiredLine(),
        name_en: line().optional(),
        name_sv: line().optional(),
        description: text().optional(),
      }),
      annotations: WRITE,
    },
    async (fields) => json(await client.addDimensionType(fields)),
  );
};
