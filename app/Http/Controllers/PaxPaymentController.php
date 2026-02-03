<?php

namespace App\Http\Controllers;

use App\Services\TerminalPaymentService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\View\View;

class PaxPaymentController extends Controller
{
    /**
     * Show the PAX A35 test payment page.
     */
    public function index(Request $request): View
    {
        $result = $request->session()->get('pax_result');

        return view('pax-test', [
            'result' => $result,
        ]);
    }

    /**
     * Trigger a payment with a random amount between $1 and $20.
     */
    public function pay(Request $request, TerminalPaymentService $terminalPaymentService): RedirectResponse
    {
        // Generate a random amount between 1.00 and 20.00
        $amountCents = random_int(100, 2000);
        $amount = $amountCents / 100;

        // Optional unique reference to help avoid duplicate transactions
        $reference = (string) Str::uuid();

        $response = $terminalPaymentService->sale($amount, $reference);

        $request->session()->flash('pax_result', $response);

        return redirect()->route('pax.test');
    }
}

