import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getMerchantAccess } from "@/lib/get-merchant-access";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  }
);

type Liquidation = {
  merchant_id_benefi: string;
  merchant_payment_date: string;
  operation_count: number;
  pos_count: number;
  pos_codes: string;
  gross_amount: number;
  merchant_net_amount: number;
};

function validDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

export async function GET(request: Request) {
  try {
    const merchantAccess = await getMerchantAccess();

    if (!merchantAccess) {
      return NextResponse.json(
        {
          ok: false,
          error: "No tenés acceso al Portal Comercio.",
        },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);

    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");

    const page = Number(
      searchParams.get("page") ?? "1"
    );

    const exportAll =
      searchParams.get("export") === "true";

    const pageSize = 25;

    if (
      !validDate(dateFrom) ||
      !validDate(dateTo) ||
      dateFrom! > dateTo!
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "El período seleccionado no es válido.",
        },
        { status: 400 }
      );
    }

    if (!Number.isSafeInteger(page) || page < 1) {
      return NextResponse.json(
        {
          ok: false,
          error: "Número de página inválido.",
        },
        { status: 400 }
      );
    }

    const from = dateFrom!;
    const to = dateTo!;

    const periodDays =
      (new Date(`${to}T00:00:00Z`).getTime() -
        new Date(`${from}T00:00:00Z`).getTime()) /
        86400000 +
      1;

    if (periodDays > 93) {
      return NextResponse.json(
        {
          ok: false,
          error: "Seleccioná un período de hasta 93 días.",
        },
        { status: 400 }
      );
    }

    const {
      allowedMerchantIds,
      fullMerchantAccessIds,
      allowedBranchIds,
    } = merchantAccess;

    if (
      fullMerchantAccessIds.length === 0 &&
      allowedBranchIds.length === 0
    ) {
      return NextResponse.json({
        ok: true,
        liquidations: [],
        merchants: [],
        pagination: {
          page: 1,
          pageSize,
          totalLiquidations: 0,
          totalPages: 1,
        },
      });
    }

    const inicioConsulta = performance.now();

    // =========================
    // CONSULTAR LIQUIDACIONES
    // =========================

    const liquidationMap =
      new Map<string, Liquidation>();

    const batchSize = 500;

    let offset = 0;

    while (true) {
      let query = supabase
        .from("menta_liquidation_summary")
        .select(`
          merchant_id_benefi,
          merchant_branch_id_benefi,
          merchant_payment_date,
          operation_count,
          pos_count,
          pos_codes,
          gross_amount,
          merchant_net_amount
        `)
        .gte("merchant_payment_date", from)
        .lte("merchant_payment_date", to);

      if (
        fullMerchantAccessIds.length > 0 &&
        allowedBranchIds.length > 0
      ) {
        query = query.or(
          [
            `merchant_id_benefi.in.(${fullMerchantAccessIds.join(",")})`,
            `merchant_branch_id_benefi.in.(${allowedBranchIds.join(",")})`,
          ].join(",")
        );
      } else if (
        fullMerchantAccessIds.length > 0
      ) {
        query = query.in(
          "merchant_id_benefi",
          fullMerchantAccessIds
        );
      } else {
        query = query.in(
          "merchant_branch_id_benefi",
          allowedBranchIds
        );
      }

      const { data, error } = await query
        .order("merchant_payment_date", {
          ascending: false,
        })
        .order("merchant_id_benefi", {
          ascending: true,
        })
        .order("merchant_branch_id_benefi", {
          ascending: true,
          nullsFirst: true,
        })
        .range(
          offset,
          offset + batchSize - 1
        );

      if (error) {
        throw new Error(
          `Liquidaciones: ${error.message}`
        );
      }

      const rows = data ?? [];

      // =========================
      // CONSOLIDAR POR COMERCIO
      // Y FECHA DE PAGO
      // =========================

      for (const row of rows) {
        const key = [
          row.merchant_id_benefi,
          row.merchant_payment_date,
        ].join("|");

        const existing =
          liquidationMap.get(key);

        const rowPosCodes = String(
          row.pos_codes ?? ""
        )
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);

        if (!existing) {
          liquidationMap.set(key, {
            merchant_id_benefi:
              row.merchant_id_benefi,

            merchant_payment_date:
              row.merchant_payment_date,

            operation_count:
              Number(row.operation_count ?? 0),

            pos_count:
              Number(row.pos_count ?? 0),

            pos_codes: Array.from(
              new Set(rowPosCodes)
            ).join(", "),

            gross_amount:
              Number(row.gross_amount ?? 0),

            merchant_net_amount:
              Number(row.merchant_net_amount ?? 0),
          });

          continue;
        }

        existing.operation_count +=
          Number(row.operation_count ?? 0);

        existing.pos_count +=
          Number(row.pos_count ?? 0);

        existing.gross_amount +=
          Number(row.gross_amount ?? 0);

        existing.merchant_net_amount +=
          Number(row.merchant_net_amount ?? 0);

        existing.pos_codes = Array.from(
          new Set([
            ...existing.pos_codes
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),

            ...rowPosCodes,
          ])
        ).join(", ");
      }

      if (rows.length < batchSize) {
        break;
      }

      offset += batchSize;
    }

    const allLiquidations = Array.from(
      liquidationMap.values()
    ).sort(
      (a, b) =>
        b.merchant_payment_date.localeCompare(
          a.merchant_payment_date
        ) ||
        a.merchant_id_benefi.localeCompare(
          b.merchant_id_benefi
        )
    );

    // =========================
    // PAGINACIÓN
    // =========================

    const totalLiquidations =
      allLiquidations.length;

    const totalPages = Math.max(
      1,
      Math.ceil(totalLiquidations / pageSize)
    );

    const currentPage = Math.min(
      page,
      totalPages
    );

    const startIndex =
      (currentPage - 1) * pageSize;

    const liquidations = exportAll
      ? allLiquidations
      : allLiquidations.slice(
          startIndex,
          startIndex + pageSize
        );

    // =========================
    // DATOS DEL COMERCIO
    // =========================

    const merchantsResult =
      allowedMerchantIds.length > 0
        ? await supabase
            .from("merchants")
            .select(`
              id,
              name,
              cuit,
              address,
              street,
              street_number,
              floor,
              apartment,
              postal_code,
              city,
              province
            `)
            .in("id", allowedMerchantIds)
            .order("name", {
              ascending: true,
            })
        : {
            data: [],
            error: null,
          };

    if (merchantsResult.error) {
      throw new Error(
        `Comercios: ${merchantsResult.error.message}`
      );
    }

    console.log(
      "[Portal Comercio - Liquidaciones]",
      Math.round(
        performance.now() - inicioConsulta
      ),
      "ms"
    );

    return NextResponse.json({
      ok: true,

      liquidations,

      merchants:
        merchantsResult.data ?? [],

      pagination: {
        page: currentPage,
        pageSize,
        totalLiquidations,
        totalPages,
        dateFrom: from,
        dateTo: to,
      },
    });
  } catch (error) {
    console.error(
      "Error cargando liquidaciones del comercio:",
      error
    );

    return NextResponse.json(
      {
        ok: false,
        error:
          "No se pudieron cargar las liquidaciones.",
      },
      { status: 500 }
    );
  }
}