"use strict";

/**
 * @file PayPalOrderStates.js
 * @description Patrón GoF State (`IPaymentOrderState`) para gobernar el ciclo
 *   de vida y las transiciones válidas de una orden PayPal (`CREATED`, `CAPTURING`,
 *   `CAPTURED`, `FAILED`, `REFUNDED`), bloqueando de forma determinista cualquier
 *   doble captura o transición inválida.
 *
 * Referencias:
 *   - Refactor CU20.md (§1, §2, §3, Modelo ER)
 *   - supabase/migrations/20261120_paypal_atomic_claim_rpc.sql
 */

const VALID_ORDER_STATES = Object.freeze(["CREATED", "CAPTURING", "CAPTURED", "FAILED", "REFUNDED"]);

function createStateError(message, code, statusCode = 409) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * Interfaz base del patrón State para órdenes de pago (`IPaymentOrderState`).
 */
class IPaymentOrderState {
  getStateName() {
    throw new Error("IPaymentOrderState.getStateName() debe ser implementado");
  }

  /**
   * Indica si la orden admite iniciar una captura desde este estado.
   * @returns {boolean}
   */
  canCapture() {
    return false;
  }

  /**
   * Indica si la transición hacia `nextStateName` es válida.
   * @param {string} _nextStateName
   * @returns {boolean}
   */
  canTransitionTo(_nextStateName) {
    return false;
  }

  /**
   * Transiciona la orden al estado `CAPTURING`.
   * @param {PayPalPaymentEntity} _paymentEntity
   */
  startCapture(_paymentEntity) {
    throw createStateError(
      `Transición inválida: no se puede iniciar captura desde el estado ${this.getStateName()}`,
      "INVALID_ORDER_STATE_TRANSITION",
      409
    );
  }

  /**
   * Transiciona la orden al estado `CAPTURED`.
   * @param {PayPalPaymentEntity} _paymentEntity
   * @param {string|null} _captureId
   */
  markCaptured(_paymentEntity, _captureId) {
    throw createStateError(
      `Transición inválida: no se puede marcar como CAPTURED desde el estado ${this.getStateName()}`,
      "INVALID_ORDER_STATE_TRANSITION",
      409
    );
  }

  /**
   * Transiciona la orden al estado `FAILED`.
   * @param {PayPalPaymentEntity} _paymentEntity
   */
  markFailed(_paymentEntity) {
    throw createStateError(
      `Transición inválida: no se puede marcar como FAILED desde el estado ${this.getStateName()}`,
      "INVALID_ORDER_STATE_TRANSITION",
      409
    );
  }

  /**
   * Revierte un lock en progreso (`CAPTURING`) de vuelta a `CREATED`.
   * @param {PayPalPaymentEntity} _paymentEntity
   */
  releaseToCreated(_paymentEntity) {
    throw createStateError(
      `Transición inválida: no se puede liberar a CREATED desde el estado ${this.getStateName()}`,
      "INVALID_ORDER_STATE_TRANSITION",
      409
    );
  }
}

class CreatedOrderState extends IPaymentOrderState {
  getStateName() {
    return "CREATED";
  }

  canCapture() {
    return true;
  }

  canTransitionTo(nextStateName) {
    return ["CAPTURING", "CAPTURED", "FAILED"].includes(nextStateName);
  }

  startCapture(paymentEntity) {
    paymentEntity.setState(new CapturingOrderState());
  }

  markCaptured(paymentEntity, captureId) {
    paymentEntity.capture_id = captureId || paymentEntity.capture_id || null;
    paymentEntity.captured_at = new Date().toISOString();
    paymentEntity.setState(new CapturedOrderState());
  }

  markFailed(paymentEntity) {
    paymentEntity.setState(new FailedOrderState());
  }
}

class CapturingOrderState extends IPaymentOrderState {
  getStateName() {
    return "CAPTURING";
  }

  canCapture() {
    return false;
  }

  canTransitionTo(nextStateName) {
    return ["CAPTURED", "CREATED", "FAILED"].includes(nextStateName);
  }

  startCapture() {
    throw createStateError(
      "Esta orden ya está siendo procesada (CAPTURING). Intenta nuevamente en unos segundos.",
      "ORDER_CAPTURE_IN_PROGRESS",
      409
    );
  }

  markCaptured(paymentEntity, captureId) {
    paymentEntity.capture_id = captureId || paymentEntity.capture_id || null;
    paymentEntity.captured_at = new Date().toISOString();
    paymentEntity.setState(new CapturedOrderState());
  }

  markFailed(paymentEntity) {
    paymentEntity.setState(new FailedOrderState());
  }

  releaseToCreated(paymentEntity) {
    paymentEntity.setState(new CreatedOrderState());
  }
}

class CapturedOrderState extends IPaymentOrderState {
  getStateName() {
    return "CAPTURED";
  }

  canCapture() {
    return false;
  }

  canTransitionTo(nextStateName) {
    return nextStateName === "REFUNDED";
  }

  startCapture() {
    throw createStateError(
      "La orden ya fue capturada previamente y no admite una nueva captura.",
      "ORDER_ALREADY_CAPTURED",
      409
    );
  }

  markCaptured() {
    throw createStateError(
      "La orden ya se encuentra en estado CAPTURED; doble captura rechazada.",
      "ORDER_ALREADY_CAPTURED",
      409
    );
  }
}

class FailedOrderState extends IPaymentOrderState {
  getStateName() {
    return "FAILED";
  }

  canCapture() {
    return true;
  }

  canTransitionTo(nextStateName) {
    return ["CAPTURING", "CREATED", "CAPTURED"].includes(nextStateName);
  }

  startCapture(paymentEntity) {
    paymentEntity.setState(new CapturingOrderState());
  }

  markCaptured(paymentEntity, captureId) {
    paymentEntity.capture_id = captureId || paymentEntity.capture_id || null;
    paymentEntity.captured_at = new Date().toISOString();
    paymentEntity.setState(new CapturedOrderState());
  }

  releaseToCreated(paymentEntity) {
    paymentEntity.setState(new CreatedOrderState());
  }
}

class RefundedOrderState extends IPaymentOrderState {
  getStateName() {
    return "REFUNDED";
  }

  canCapture() {
    return false;
  }

  canTransitionTo() {
    return false;
  }
}

/**
 * Fábrica de estados concretos a partir del nombre de estado en BD.
 * @param {string} status
 * @returns {IPaymentOrderState}
 */
function createOrderState(status) {
  switch (String(status || "CREATED").toUpperCase()) {
    case "CREATED":
      return new CreatedOrderState();
    case "CAPTURING":
      return new CapturingOrderState();
    case "CAPTURED":
      return new CapturedOrderState();
    case "FAILED":
      return new FailedOrderState();
    case "REFUNDED":
      return new RefundedOrderState();
    default:
      throw createStateError(`Estado de orden PayPal desconocido: ${status}`, "UNKNOWN_ORDER_STATE", 400);
  }
}

/**
 * Entidad de dominio `PayPalPayment` respaldada por `IPaymentOrderState`.
 */
class PayPalPaymentEntity {
  static new(row = {}) {
    return new PayPalPaymentEntity(row);
  }

  constructor(row = {}) {
    this.id = row.id || null;
    this.paypal_order_id = row.paypal_order_id || null;
    this.capture_id = row.capture_id || null;
    this.user_id = row.user_id || null;
    this.amount = row.amount !== undefined && row.amount !== null ? Number(row.amount) : null;
    this.badge_type = row.badge_type || null;
    this.idempotency_key = row.idempotency_key || null;
    this.created_at = row.created_at || null;
    this.captured_at = row.captured_at || null;
    this.state = createOrderState(row.status || "CREATED");
    this.status = this.state.getStateName();
  }

  setState(nextState) {
    this.state = nextState;
    this.status = nextState.getStateName();
  }

  canCapture() {
    return this.state.canCapture();
  }

  startCapture() {
    this.state.startCapture(this);
    return this;
  }

  markCaptured(captureId) {
    this.state.markCaptured(this, captureId);
    return this;
  }

  markFailed() {
    this.state.markFailed(this);
    return this;
  }

  releaseToCreated() {
    this.state.releaseToCreated(this);
    return this;
  }

  toRecord() {
    return {
      paypal_order_id: this.paypal_order_id,
      user_id: this.user_id,
      amount: this.amount,
      badge_type: this.badge_type,
      status: this.status,
      ...(this.capture_id ? { capture_id: this.capture_id } : {}),
      ...(this.captured_at ? { captured_at: this.captured_at } : {}),
      ...(this.idempotency_key ? { idempotency_key: this.idempotency_key } : {}),
    };
  }
}

module.exports = {
  VALID_ORDER_STATES,
  IPaymentOrderState,
  CreatedOrderState,
  CapturingOrderState,
  CapturedOrderState,
  FailedOrderState,
  RefundedOrderState,
  PayPalPaymentEntity,
  createOrderState,
};
