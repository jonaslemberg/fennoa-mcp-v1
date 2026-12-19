/** dimension_api: dimensions (laskentakohteet) and dimension types. */
import { z } from "zod";
import { type RegisterTools, READ, WRITE, json, writeNoteFor } from "./shared.js";

export const registerDimensionsTools: RegisterTools = (server, client) => {
  const writeNote = writeNoteFor(client);

  server.registerTool(
    "get_dimensions",
    {
      description:
        "All dimensions (laskentakohteet), optionally filtered by code, dimension type and/or active status.",
      inputSchema: {
        code: z.string().optional(),
        dimension_type_id: z.number().int().optional(),
        is_active: z.number().int().min(0).max(1).optional(),
      },
      annotations: READ,
    },
    async ({ code, dimension_type_id, is_active }) =>
      json(await client.getDimensions({ code, dimension_type_id, is_active })),
  );

  server.registerTool(
    "get_dimension",
    { description: "One dimension by id.", inputSchema: { id: z.number().int().positive() }, annotations: READ },
    async ({ id }) => json(await client.getDimension(id)),
  );

  server.registerTool(
    "get_dimension_types",
    {
      description: "All dimension types (e.g. cost centre, project), optionally one by id.",
      inputSchema: { dimension_type_id: z.number().int().optional() },
      annotations: READ,
    },
    async ({ dimension_type_id }) => json(await client.getDimensionTypes(dimension_type_id)),
  );

  server.registerTool(
    "add_dimension",
    {
      description:
        "Create or update a dimension (pass id to update). Required: dimension_type_id, code, name_fi." + writeNote,
      inputSchema: {
        dimension_type_id: z.number().int(),
        code: z.string(),
        name_fi: z.string(),
        name_en: z.string().optional(),
        name_sv: z.string().optional(),
        description: z.string().optional(),
        is_active: z.number().int().min(0).max(1).optional(),
        active_after: z.string().optional(),
        id: z.number().int().optional().describe("Existing dimension id to update"),
      },
      annotations: WRITE,
    },
    async (fields) => json(await client.addDimension(fields)),
  );

  server.registerTool(
    "add_dimension_type",
    {
      description: "Create a dimension type. Required: name_fi." + writeNote,
      inputSchema: {
        name_fi: z.string(),
        name_en: z.string().optional(),
        name_sv: z.string().optional(),
        description: z.string().optional(),
      },
      annotations: WRITE,
    },
    async (fields) => json(await client.addDimensionType(fields)),
  );
};
