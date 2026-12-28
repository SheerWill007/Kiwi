use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;
use utoipa::ToSchema;

/// Why a request failed. Programs can match on these; they do not change once released.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    NotFound,
    MethodNotAllowed,
}

/// The one shape every failed request returns.
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorBody {
    pub code: ErrorCode,
    /// Explanation for people. The wording may change.
    pub message: &'static str,
}

impl ErrorCode {
    const fn status(self) -> StatusCode {
        match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::NotFound => "There is nothing at this address.",
            Self::MethodNotAllowed => "This address does not accept that method.",
        }
    }
}

impl IntoResponse for ErrorCode {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            code: self,
            message: self.message(),
        };

        (self.status(), Json(body)).into_response()
    }
}
