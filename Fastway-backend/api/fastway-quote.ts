import type { VercelRequest, VercelResponse } from "@vercel/node"

const FASTWAY_RATES_URL = "https://api.portal.fastway.co.za/rates"

function positiveNumber(value: unknown, fallback?: number) {
    const number = Number(value)

    return Number.isFinite(number) && number > 0 ? number : fallback
}

function southAfricanDate() {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Johannesburg",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date())
}

export default async function handler(
    request: VercelRequest,
    response: VercelResponse
) {
    const allowedOrigin = process.env.FRONTEND_URL || "*"

    response.setHeader("Access-Control-Allow-Origin", allowedOrigin)
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS")
    response.setHeader("Access-Control-Allow-Headers", "Content-Type")
    response.setHeader("Vary", "Origin")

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
            streetAddress,
            suburb,
            city,
            province,
            postcode,
            weightKg,
            lengthCm,
            widthCm,
            heightCm,
            declaredValue,
        } = request.body ?? {}

        if (typeof suburb !== "string" || suburb.trim().length === 0) {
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

        const parcelWeight = positiveNumber(weightKg)

        if (!parcelWeight) {
            return response.status(400).json({
                error: "A valid parcel weight is required.",
            })
        }

        const apiKey = process.env.FASTWAY_API_KEY

        if (!apiKey) {
            console.error("Missing FASTWAY_API_KEY environment variable.")

            return response.status(500).json({
                error: "Fastway is not configured on the server.",
            })
        }

        const collectionDate = southAfricanDate()
        const parcelLength = positiveNumber(lengthCm, 25)
        const parcelWidth = positiveNumber(widthCm, 20)
        const parcelHeight = positiveNumber(heightCm, 10)
        const shipmentValue = Math.max(0, Number(declaredValue) || 0)

        const fastwayRequest = {
            collection_address: {
                type: "business",
                company: "CANDY GEMS",
                street_address: "112 Race Course Road",
                local_area: "Kenwyn",
                city: "Cape Town",
                zone: "Western Cape",
                country: "ZA",
                code: "7780",
            },
            delivery_address: {
                type: "residential",
                company: "",
                street_address:
                    typeof streetAddress === "string"
                        ? streetAddress.trim()
                        : "",
                local_area: suburb.trim(),
                city:
                    typeof city === "string" && city.trim()
                        ? city.trim()
                        : suburb.trim(),
                zone:
                    typeof province === "string" ? province.trim() : "",
                country: "ZA",
                code: postcode.trim(),
            },
            parcels: [
                {
                    submitted_length_cm: parcelLength,
                    submitted_width_cm: parcelWidth,
                    submitted_height_cm: parcelHeight,
                    submitted_weight_kg: parcelWeight,
                },
            ],
            declared_value: shipmentValue,
            collection_min_date: collectionDate,
            delivery_min_date: collectionDate,
        }

        const fastwayResponse = await fetch(FASTWAY_RATES_URL, {
            method: "POST",
            headers: {
                Accept: "application/json",
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(fastwayRequest),
        })

        const responseText = await fastwayResponse.text()

        let fastwayData: unknown

        try {
            fastwayData = JSON.parse(responseText)
        } catch {
            console.error("Fastway returned invalid JSON.")

            return response.status(502).json({
                error: "Fastway returned an invalid response.",
            })
        }

        if (!fastwayResponse.ok) {
            console.error("Fastway API error:", fastwayData)

            return response.status(fastwayResponse.status).json({
                error:
                    fastwayResponse.status === 401
                        ? "Fastway rejected the configured API key."
                        : "Fastway could not calculate delivery for this address.",
                details: fastwayData,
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
