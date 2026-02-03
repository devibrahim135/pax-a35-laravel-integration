<?php

use Illuminate\Support\Facades\Route;
use App\Http\Controllers\PaxPaymentController;

/*
|--------------------------------------------------------------------------
| Web Routes
|--------------------------------------------------------------------------
|
| Here is where you can register web routes for your application. These
| routes are loaded by the RouteServiceProvider and all of them will
| be assigned to the "web" middleware group. Make something great!
|
*/

Route::get('/', function () {
    return view('welcome');
});

Route::get('/pax-test', [PaxPaymentController::class, 'index'])
    ->name('pax.test');

Route::post('/pax-test/pay', [PaxPaymentController::class, 'pay'])
    ->name('pax.test.pay');

