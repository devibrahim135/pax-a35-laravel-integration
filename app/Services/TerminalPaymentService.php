<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class TerminalPaymentService
{
    /**
     * Perform a sale transaction on the PAX terminal.
     *
     * @param  float       $amount    Amount in major units (e.g. 12.34 for $12.34).
     * @param  string|null $reference Optional unique reference for the transaction.
     * @return array                  Normalized response data.
     */
    public function sale(float $amount, ?string $reference = null): array
    {
        $gatewayType = env('PAX_GATEWAY_TYPE', 'http');

        if ($gatewayType !== 'http') {
            return [
                'success' => false,
                'amount' => $amount,
                'message' => "PAX gateway type '{$gatewayType}' is not implemented. Use 'http'.",
                'raw' => null,
            ];
        }

        $url = env('PAX_GATEWAY_URL');

        if (!$url) {
            return [
                'success' => false,
                'amount' => $amount,
                'message' => 'PAX_GATEWAY_URL is not configured in the environment.',
                'raw' => null,
            ];
        }

        $currency = env('PAX_CURRENCY', 'USD');
        $timeout = (int) env('PAX_TIMEOUT', 60);

        $reference = $reference ?: (string) Str::uuid();

        $payload = [
            'amount' => $this->formatAmount($amount),
            'currency' => $currency,
            'reference' => $reference,
        ];

        Log::info('PAX sale request', [
            'url' => $url,
            'payload' => $payload,
        ]);

        try {
            $response = Http::timeout($timeout)->post($url, $payload);

            $body = $response->json();
            if ($body === null) {
                $body = ['raw' => $response->body()];
            }

            $success = $response->successful() && ($body['success'] ?? true);

            $normalized = [
                'success' => $success,
                'amount' => $amount,
                'approvalCode' => $body['approvalCode'] ?? null,
                'responseCode' => $body['responseCode'] ?? null,
                'message' => $body['message'] ?? ($body['responseText'] ?? ($success ? 'Approved' : 'Declined or error')),
                'reference' => $reference,
                'statusCode' => $response->status(),
                'raw' => $body,
            ];

            Log::info('PAX sale response', $normalized);

            return $normalized;
        } catch (\Throwable $e) {
            Log::error('PAX sale error', [
                'message' => $e->getMessage(),
                'exception' => get_class($e),
                'amount' => $amount,
                'reference' => $reference,
            ]);

            return [
                'success' => false,
                'amount' => $amount,
                'approvalCode' => null,
                'responseCode' => null,
                'message' => 'Error communicating with payment terminal: ' . $e->getMessage(),
                'reference' => $reference,
                'statusCode' => null,
                'raw' => null,
            ];
        }
    }

    /**
     * Format the amount for the gateway.
     *
     * Adjust this if the gateway expects minor units (e.g. cents).
     */
    protected function formatAmount(float $amount): string
    {
        return number_format($amount, 2, '.', '');
    }
}

