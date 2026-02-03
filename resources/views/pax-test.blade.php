<!DOCTYPE html>
<html lang="{{ str_replace('_', '-', app()->getLocale()) }}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>PAX A35 Test Payment</title>
    <link rel="preconnect" href="https://fonts.bunny.net">
    <link href="https://fonts.bunny.net/css?family=figtree:400,600&display=swap" rel="stylesheet" />
    <style>
        body {
            margin: 0;
            font-family: Figtree, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            background-color: #f3f4f6;
            color: #111827;
        }
        .page {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 1.5rem;
        }
        .card {
            max-width: 480px;
            width: 100%;
            background-color: #ffffff;
            border-radius: 0.75rem;
            box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
            padding: 1.75rem 1.5rem;
        }
        .card h1 {
            font-size: 1.5rem;
            font-weight: 600;
            margin: 0 0 0.75rem 0;
        }
        .card p {
            margin: 0 0 1.25rem 0;
            color: #4b5563;
            font-size: 0.95rem;
        }
        .status {
            margin-bottom: 1.25rem;
            padding: 0.75rem 0.9rem;
            border-radius: 0.5rem;
            font-size: 0.9rem;
        }
        .status.success {
            background-color: #ecfdf5;
            color: #166534;
            border: 1px solid #bbf7d0;
        }
        .status.error {
            background-color: #fef2f2;
            color: #b91c1c;
            border: 1px solid #fecaca;
        }
        .meta {
            font-size: 0.85rem;
            color: #6b7280;
        }
        .meta dt {
            font-weight: 600;
            color: #374151;
        }
        .meta dd {
            margin: 0 0 0.35rem 0;
        }
        .btn-row {
            margin-top: 1.5rem;
            display: flex;
            justify-content: flex-end;
        }
        button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 0.65rem 1.25rem;
            border-radius: 9999px;
            border: none;
            background: linear-gradient(to right, #ef4444, #b91c1c);
            color: #ffffff;
            font-weight: 600;
            font-size: 0.95rem;
            cursor: pointer;
            transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
            box-shadow: 0 10px 15px -3px rgba(239, 68, 68, 0.4);
        }
        button:hover {
            transform: translateY(-1px);
            box-shadow: 0 20px 25px -5px rgba(239, 68, 68, 0.5);
            background: linear-gradient(to right, #f97316, #ea580c);
        }
        button:active {
            transform: translateY(0);
            box-shadow: 0 4px 6px -1px rgba(239, 68, 68, 0.4);
        }
        button:disabled {
            opacity: 0.6;
            cursor: not-allowed;
            box-shadow: none;
        }
        .hint {
            margin-top: 0.75rem;
            font-size: 0.8rem;
            color: #6b7280;
        }
    </style>
</head>
<body>
    <div class="page">
        <div class="card">
            <h1>PAX A35 Test Payment</h1>
            <p>
                Click the button below to send a random test payment between
                <strong>$1.00</strong> and <strong>$20.00</strong> to your connected PAX A35 terminal.
                You will complete the card entry on the device.
            </p>

            @if (!empty($result))
                @php
                    $isSuccess = $result['success'] ?? false;
                    $amount = $result['amount'] ?? null;
                @endphp

                <div class="status {{ $isSuccess ? 'success' : 'error' }}">
                    <strong>{{ $isSuccess ? 'Approved' : 'Not approved' }}</strong>
                    <div>
                        {{ $result['message'] ?? ($isSuccess ? 'Payment approved.' : 'Payment declined or error.') }}
                    </div>
                </div>

                <dl class="meta">
                    @if($amount !== null)
                        <dt>Amount</dt>
                        <dd>${{ number_format((float) $amount, 2) }}</dd>
                    @endif

                    @if(!empty($result['reference']))
                        <dt>Reference</dt>
                        <dd>{{ $result['reference'] }}</dd>
                    @endif

                    @if(!empty($result['approvalCode']))
                        <dt>Approval code</dt>
                        <dd>{{ $result['approvalCode'] }}</dd>
                    @endif

                    @if(!empty($result['responseCode']))
                        <dt>Response code</dt>
                        <dd>{{ $result['responseCode'] }}</dd>
                    @endif

                    @if(array_key_exists('statusCode', $result) && $result['statusCode'] !== null)
                        <dt>HTTP status</dt>
                        <dd>{{ $result['statusCode'] }}</dd>
                    @endif

                    @if(!empty($result['raw']['deviceResponseHex']))
                        <dt>Device response (hex)</dt>
                        <dd><code style="word-break: break-all; font-size: 0.8rem;">{{ $result['raw']['deviceResponseHex'] }}</code></dd>
                    @endif
                    @if(!empty($result['raw']['bytesReceived']))
                        <dt>Bytes received</dt>
                        <dd>{{ $result['raw']['bytesReceived'] }}</dd>
                    @endif
                </dl>
            @else
                <p class="meta">
                    No payments have been made yet in this session.
                </p>
            @endif

            <form method="POST" action="{{ route('pax.test.pay') }}">
                @csrf
                <div class="btn-row">
                    <button type="submit">
                        Make Payment
                    </button>
                </div>
            </form>

            <div class="hint">
                Ensure your Windows PAX middleware / local API is running and the A35 is online.
            </div>
        </div>
    </div>
</body>
</html>

