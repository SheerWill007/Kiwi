use axum::{
    Json,
    extract::rejection::{JsonRejection, PathRejection, QueryRejection},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use common::node::NodeError;
use serde::Serialize;
use utoipa::ToSchema;

/// Why a request failed. Programs can match on these; they do not change once released.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Something in the request is missing or cannot be right.
    InvalidRequest,
    /// There is no session, or it has ended. Signing in again helps.
    Unauthorized,
    /// The code to sign in was used before, is too old, or does not fit the signature.
    SignInFailed,
    /// This website may not use the API.
    OriginNotAllowed,
    NotFound,
    MethodNotAllowed,
    /// Another device was faster. Read the latest version first.
    Conflict,
    TooLarge,
    TooManyRequests,
    Internal,
    /// Something that this needs does not answer, or takes too long. It may work again soon.
    Unavailable,
}

/// The one shape every failed request returns.
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorBody {
    pub code: ErrorCode,
    /// Explanation for people. The wording may change.
    pub message: &'static str,
}

/// How long to wait after too many requests, in seconds.
pub const WAIT: u16 = 60;

impl ErrorCode {
    const fn status(self) -> StatusCode {
        match self {
            Self::InvalidRequest | Self::SignInFailed => StatusCode::BAD_REQUEST,
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::OriginNotAllowed => StatusCode::FORBIDDEN,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
            Self::Conflict => StatusCode::CONFLICT,
            Self::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Self::TooManyRequests => StatusCode::TOO_MANY_REQUESTS,
            Self::Internal => StatusCode::INTERNAL_SERVER_ERROR,
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "Something in this request is missing or not allowed.",
            Self::Unauthorized => "Sign in first.",
            Self::SignInFailed => "This did not prove whose account it is. Ask for a new code.",
            Self::OriginNotAllowed => "This website may not use this address.",
            Self::NotFound => "There is nothing at this address.",
            Self::MethodNotAllowed => "This address does not accept that method.",
            Self::Conflict => "Another device has changed this. Read the latest version first.",
            Self::TooLarge => "This is more than fits.",
            Self::TooManyRequests => "Too many requests. Wait a minute.",
            Self::Internal => "Something went wrong here.",
            Self::Unavailable => "This does not work right now. Try again soon.",
        }
    }
}

impl IntoResponse for ErrorCode {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            code: self,
            message: self.message(),
        };
        let mut response = (self.status(), Json(body)).into_response();
        if self == Self::TooManyRequests {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(WAIT));
        }
        response
    }
}

/// The messages of the database repeat values, such as addresses. So the log gets only the kind of problem.
impl From<sqlx::Error> for ErrorCode {
    fn from(error: sqlx::Error) -> Self {
        match &error {
            sqlx::Error::Database(problem) => {
                tracing::error!(code = ?problem.code(), constraint = ?problem.constraint(), "the database refused");
                Self::Internal
            }
            sqlx::Error::PoolTimedOut | sqlx::Error::Io(_) | sqlx::Error::PoolClosed => {
                tracing::error!("the database does not answer");
                Self::Unavailable
            }
            _ => {
                tracing::error!("the database gave something unexpected");
                Self::Internal
            }
        }
    }
}

impl From<redis::RedisError> for ErrorCode {
    fn from(error: redis::RedisError) -> Self {
        tracing::error!(problem = error.category(), "redis does not answer");
        Self::Unavailable
    }
}

impl From<NodeError> for ErrorCode {
    fn from(error: NodeError) -> Self {
        // It names the hosts, and neither addresses nor keys.
        tracing::warn!(%error);
        Self::Unavailable
    }
}

impl From<JsonRejection> for ErrorCode {
    fn from(rejection: JsonRejection) -> Self {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            Self::TooLarge
        } else {
            Self::InvalidRequest
        }
    }
}

impl From<QueryRejection> for ErrorCode {
    fn from(_: QueryRejection) -> Self {
        Self::InvalidRequest
    }
}

impl From<PathRejection> for ErrorCode {
    fn from(_: PathRejection) -> Self {
        Self::NotFound
    }
}
