
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { mentaRequest } from "@/lib/menta/client";

const MENTA_TEST_MERCHANT_ID =
  "89f03c63-106e-44ca-b2cc-630f6cf8d56f";

const MENTA_TEST_TERMINAL_ID =
  "2f7be4d2-a2e1-439b-a326-d25f3551b0bd";

type MentaShiftTransaction = {
  merchant_id?: string | null;
  terminal_id?: string | null;
  transaction_id?: string | null;
  operation_id?: string | null;
  operation_number?: string | number | null;
  serial_number?: string | null;
  operation_type?: string | null;
  payment_method?: string | null;
  gross_amount?: number | string | null;
  currency?: string | null;
  datetime?: string | null;
  status?: string | null;
  installments?: number | string | null;
  financing?: string | null;
  acquirer?: string | null;
  operation_detail?: {
    reference_operation_id?: string | null;
    reference_operation_number?: string | number | null;
    card?: {
      card_brand?: string | null;
      is_international_card?: boolean | null;
    } | null;
  } | null;
};


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const MAX_PERIOD_MS = 31 * 24 * 60 * 60 * 1000;

type MentaResponse = {
  content?: MentaShiftTransaction[];
  total_elements?: number;
  total_pages?: number;
  number?: number;
};

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function validateScalar(
  value: unknown,
  allowedTypes: ("string" | "number" | "boolean")[]
): void {
  if (value === null || value === undefined) {
    return;
  }

  if (
    !allowedTypes.some((type) => typeof value === type) ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    throw new Error("INVALID_MENTA_FIELD");
  }
}

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.POS_MENTA_BRIDGE_SECRET;

  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) {
    return false;
  }

  const authorization =
    request.headers.get("authorization") || "";

  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(authorization);

  if (expected.length !== received.length) {
    return false;
  }

  return timingSafeEqual(expected, received);
}

export async function GET(request: NextRequest) {
  
if (
  process.env.VERCEL_ENV !== "production" ||
  process.env.POS_INTEGRATION_ONLY === "true" ||
  process.env.NEXT_PUBLIC_SUPABASE_URL
    ?.trim()
    .replace(/\/+$/, "") !==
    "https://nmtgmdiltonryuafcyia.supabase.co" ||
  process.env.POS_MENTA_BRIDGE_ENABLED !== "true"
) {

    return json(
      {
        ok: false,
        code: "BRIDGE_DISABLED",
      },
      404
    );
  }

  if (!isAuthorized(request)) {
    return json(
      {
        ok: false,
        code: "UNAUTHORIZED",
      },
      401
    );
  }

  const params = request.nextUrl.searchParams;

  const allowedParams = new Set([
    "page",
    "size",
    "start",
    "end",
    "merchantId",
  ]);

  for (const key of params.keys()) {
    if (
      !allowedParams.has(key) ||
      params.getAll(key).length !== 1
    ) {
      return json(
        {
          ok: false,
          code: "INVALID_PARAMETERS",
        },
        400
      );
    }
  }

  if (
    params.get("merchantId") !== MENTA_TEST_MERCHANT_ID
  ) {
    return json(
      {
        ok: false,
        code: "MERCHANT_FORBIDDEN",
      },
      403
    );
  }

  const pageValue = params.get("page") || "";
  const sizeValue = params.get("size") || "";

  const page = Number(pageValue);
  const size = Number(sizeValue);

  const start = params.get("start") || "";
  const end = params.get("end") || "";

  const startTime = Date.parse(start);
  const endTime = Date.parse(end);

  if (
    !/^\d+$/.test(pageValue) ||
    !/^\d+$/.test(sizeValue) ||
    !Number.isInteger(page) ||
    page < 0 ||
    page >= MAX_PAGES ||
    size !== PAGE_SIZE ||
    !Number.isFinite(startTime) ||
    !Number.isFinite(endTime) ||
    startTime > endTime ||
    endTime > Date.now() ||
    endTime - startTime > MAX_PERIOD_MS
  ) {
    return json(
      {
        ok: false,
        code: "INVALID_QUERY",
      },
      400
    );
  }

  
try {
  const mentaApiUrl =
    process.env.MENTA_API_URL ||
    "https://api.menta.global/api";

  if (
    mentaApiUrl !== "https://api.menta.global/api"
  ) {
    throw new Error("INVALID_MENTA_API_URL");
  }

  const mentaParams = new URLSearchParams({

      page: String(page),
      size: String(PAGE_SIZE),
      start: new Date(startTime).toISOString(),
      end: new Date(endTime).toISOString(),
      merchantId: MENTA_TEST_MERCHANT_ID,
    });

    const result = await mentaRequest<MentaResponse>(
      `/v2/transaction-reports?${mentaParams.toString()}`,
      {
        method: "GET",
        strictRedirect: true,
      }
    );

    if (
      !result ||
      !Array.isArray(result.content) ||
      result.content.length > PAGE_SIZE ||
      typeof result.total_pages !== "number" ||
      !Number.isInteger(result.total_pages) ||
      result.total_pages < 0 ||
      result.total_pages > MAX_PAGES ||
      typeof result.total_elements !== "number" ||
      !Number.isInteger(result.total_elements) ||
      result.total_elements < 0 ||
      result.total_elements > PAGE_SIZE * MAX_PAGES ||
      (
        result.number !== undefined &&
        result.number !== page
      )
    ) {
      throw new Error("INVALID_MENTA_RESPONSE");
    }

    const content = result.content.map((transaction) => {
            for (const value of [
        transaction.merchant_id,
        transaction.terminal_id,
        transaction.transaction_id,
        transaction.operation_id,
        transaction.serial_number,
        transaction.operation_type,
        transaction.payment_method,
        transaction.currency,
        transaction.datetime,
        transaction.status,
        transaction.financing,
        transaction.acquirer,
        transaction.operation_detail?.reference_operation_id,
        transaction.operation_detail?.card?.card_brand,
      ]) {
        validateScalar(value, ["string"]);
      }

      for (const value of [
        transaction.operation_number,
        transaction.gross_amount,
        transaction.installments,
        transaction.operation_detail?.reference_operation_number,
      ]) {
        validateScalar(value, ["string", "number"]);
      }

      validateScalar(
        transaction.operation_detail?.card?.is_international_card,
        ["boolean"]
      );
      if (
        transaction.merchant_id !== MENTA_TEST_MERCHANT_ID ||
        transaction.terminal_id !== MENTA_TEST_TERMINAL_ID
      ) {
        throw new Error("MENTA_SCOPE_MISMATCH");
      }

      const datetime = Date.parse(
        transaction.datetime || ""
      );

      if (
        !Number.isFinite(datetime) ||
        datetime < startTime ||
        datetime > endTime ||
        !String(transaction.operation_id ?? "").trim()
      ) {
        throw new Error("INVALID_MENTA_TRANSACTION");
      }

      return {
        merchant_id: transaction.merchant_id,
        terminal_id: transaction.terminal_id,
        transaction_id: transaction.transaction_id,
        operation_id: transaction.operation_id,
        operation_number: transaction.operation_number,
        serial_number: transaction.serial_number,
        operation_type: transaction.operation_type,
        payment_method: transaction.payment_method,
        gross_amount: transaction.gross_amount,
        currency: transaction.currency,
        datetime: transaction.datetime,
        status: transaction.status,
        installments: transaction.installments,
        financing: transaction.financing,
        acquirer: transaction.acquirer,
        operation_detail: {
          reference_operation_id:
            transaction.operation_detail?.reference_operation_id,
          reference_operation_number:
            transaction.operation_detail?.reference_operation_number,
          card: {
            card_brand:
              transaction.operation_detail?.card?.card_brand,
            is_international_card:
              transaction.operation_detail?.card?.is_international_card,
          },
        },
      };
    });

    return json({
      content,
      total_elements: result.total_elements,
      total_pages: result.total_pages,
      number_of_elements: content.length,
      number: page,
      first: page === 0,
      last: page >= result.total_pages - 1,
    });
  } catch {
    console.error("[POS MENTA BRIDGE] Consulta rechazada.");

    return json(
      {
        ok: false,
        code: "MENTA_QUERY_FAILED",
        message: "No se pudieron recuperar las operaciones de prueba.",
      },
      502
    );
  }
}
