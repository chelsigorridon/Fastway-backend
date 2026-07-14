import type { VercelRequest, VercelResponse } from "@vercel/node"

export default async function handler(
    request: VercelRequest,
    response: VercelResponse
) {
    response.setHeader("Access-Control-Allow-Origin", "*")
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS")
    response.setHeader("Access-Control-Allow-Headers", "Content-Type")

    if (request.method === "OPTIONS") {
        return response.status(204).end()
    }

    if (request.method !== "POST") {
        return response.status(405).json({
            error: "Only POST requests are allowed.",
        })
    }

    try {
        const {
            suburb,
            postcode,
            weightKg,
            lengthCm,
            widthCm,
            heightCm,
        } = request.body ?? {}

        if (
            typeof suburb !== "string" ||
            suburb.trim().length === 0
        ) {
            return response.status(400).json({
                error: "Suburb is required.",
            })
        }

        if (
            typeof postcode !== "string" ||
            !/^\d{4}$/.test(postcode.trim())
        ) {
            return response.status(400).json({
                error: "A valid four-digit postcode is required.",
            })
        }

        const parcelWeight = Number(weightKg)

        if (!Number.isFinite(parcelWeight) || parcelWeight <= 0) {
            return response.status(400).json({
                error: "A valid parcel weight is required.",
            })
        }

        const apiKey = process.env.FASTWAY_API_KEY
        const rfCode = process.env.FASTWAY_RF_CODE

        if (!apiKey || !rfCode) {
            console.error("Missing Fastway environment variables.")

            return response.status(500).json({
                error: "Fastway is not configured on the server.",
            })
        }

        const fastwayUrl = new URL(
            [
                "https://api.fastway.org/v2/psc/lookup",
                encodeURIComponent(rfCode),
                encodeURIComponent(suburb.trim()),
                encodeURIComponent(postcode.trim()),
                encodeURIComponent(String(parcelWeight)),
            ].join("/")
        )

        fastwayUrl.searchParams.set("api_key", apiKey)

        const parcelLength = Number(lengthCm)
        const parcelWidth = Number(widthCm)
        const parcelHeight = Number(heightCm)

        const hasDimensions =
            Number.isFinite(parcelLength) &&
            parcelLength > 0 &&
            Number.isFinite(parcelWidth) &&
            parcelWidth > 0 &&
            Number.isFinite(parcelHeight) &&
            parcelHeight > 0

        if (hasDimensions) {
            fastwayUrl.searchParams.set(
                "LengthInCm",
                String(parcelLength)
            )

            fastwayUrl.searchParams.set(
                "WidthInCm",
                String(parcelWidth)
            )

            fastwayUrl.searchParams.set(
                "HeightInCm",
                String(parcelHeight)
            )
        }

        const fastwayResponse = await fetch(fastwayUrl.toString(), {
            method: "GET",
            headers: {
                Accept: "application/json",
            },
        })

        const responseText = await fastwayResponse.text()

        let fastwayData: unknown

        try {
            fastwayData = JSON.parse(responseText)
        } catch {
            console.error(
                "Fastway returned invalid JSON:",
                responseText
            )

            return response.status(502).json({
                error: "Fastway returned an invalid response.",
            })
        }

        if (!fastwayResponse.ok) {
            console.error("Fastway API error:", fastwayData)

            return response.status(502).json({
                error:
                    "Fastway could not calculate delivery for this address.",
            })
        }

        return response.status(200).json({
            success: true,
            data: fastwayData,
        })
    } catch (error) {
        console.error("Fastway quote error:", error)

        return response.status(500).json({
            error: "Delivery could not be calculated right now.",
        })
    }
}